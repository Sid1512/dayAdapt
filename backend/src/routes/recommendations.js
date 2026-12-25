const express = require('express');
const { randomBytes, createHash } = require('crypto');
const { getAdminClient } = require('../config/supabase');
const { authMiddleware, allowDemo } = require('../middleware/auth');
const { takeClaudeCall, tooManyClaudeCalls } = require('../middleware/claudeLimit');
const { shiftDate } = require('../utils/wearCounts');
const { getPreFilteredCandidates } = require('../services/prefilter');
const { getWeatherForRecommendation, weatherFromClient } = require('../services/weather');
const { recommendOutfit } = require('../services/recommendationLLM');

const router = express.Router();

// One recommendation per date + occasion + area + wardrobe version serves
// every demo visitor in that area and keeps Claude calls bounded. Areas are
// whole degrees of lat/lon (~100 km).
const DEMO_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const DEMO_CACHE_MAX = 500;
const demoCache = new Map();
const ACTIVITIES = new Set(['casual', 'work', 'gym', 'party']);

function demoCacheKey(date, activity, lat, lon, weather, wardrobeSig) {
  const area = lat != null && lon != null && !Number.isNaN(lat) && !Number.isNaN(lon)
    ? `${Math.round(lat)},${Math.round(lon)}`
    : 'none';
  // Coarse weather bucket: weather sent by the browser can't serve a wrong outfit to
  // others, and a morning outfit isn't reused after the weather turns.
  const wx = weather ? `${Math.round(weather.feels_like_c / 4)}${weather.is_rainy_or_snowy ? 'r' : ''}` : 'none';
  return `${date}|${activity || 'casual'}|${area}|${wx}|${wardrobeSig}`;
}

// Any wardrobe edit (reseed, rename, retag) must skip outfits cached for the old wardrobe.
async function demoWardrobeSig(userId) {
  const { data, error } = await getAdminClient()
    .from('wardrobe_items').select('id,name,description,category,layer,tags').eq('user_id', userId).order('id');
  if (error) throw error;
  return createHash('sha1').update(JSON.stringify(data)).digest('base64url').slice(0, 12);
}

function getDemoCached(key) {
  const hit = demoCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > DEMO_CACHE_TTL_MS) {
    demoCache.delete(key);
    return null;
  }
  return hit.body;
}

function setDemoCached(key, body) {
  if (demoCache.size >= DEMO_CACHE_MAX) demoCache.delete(demoCache.keys().next().value);
  demoCache.set(key, { at: Date.now(), body });
}

/**
 * Compute a 0–100 readiness score.
 *
 * Scoring (100 pts):
 *   Slot coverage  (30 pts): 10 per filled mandatory slot (top_inner, bottom, footwear)
 *   Warmth match   (30 pts): avg warmth of all worn items vs ideal for feels_like temp
 *   Rain readiness (20 pts): waterproof footwear + outer layer when rainy
 *   Breathability  (10 pts): avg breathability when feels_like > 22°C
 */
function computeReadinessScore(outfit, candidates, weather) {
  function resolve(slotItem, slotCandidates) {
    if (!slotItem?.item_id) return null;
    return (slotCandidates || []).find((c) => c.item_id === slotItem.item_id) || null;
  }

  const topInner  = resolve(outfit.top_inner,  candidates.top_inner  || []);
  const topOuter  = resolve(outfit.top_outer,  candidates.top_outer  || []);
  const bottom    = resolve(outfit.bottom,     candidates.bottom     || []);
  const footwear  = resolve(outfit.footwear,   candidates.footwear   || []);
  const optItems  = (outfit.optional || [])
    .map((o) => resolve(o, candidates.optional || []))
    .filter(Boolean);

  // Items actually being worn
  const mandatoryWorn = [topInner, bottom, footwear].filter(Boolean);
  const allWorn = [...mandatoryWorn, topOuter, ...optItems].filter(Boolean);

  // 1. Slot coverage (30 pts)
  const slotScore = mandatoryWorn.length * 10;

  // 2. Warmth match (30 pts)
  const feelsLike = weather ? Number(weather.feels_like_c) : null;
  let warmthScore = 15;
  if (feelsLike !== null && !Number.isNaN(feelsLike)) {
    let idealWarmth;
    if (feelsLike <= 0)        idealWarmth = 5;
    else if (feelsLike <= 8)   idealWarmth = 4;
    else if (feelsLike <= 16)  idealWarmth = 3;
    else if (feelsLike <= 24)  idealWarmth = 2;
    else                       idealWarmth = 1;

    const warmths = allWorn.map((it) => Number(it?.tags?.warmth) || 3);
    if (warmths.length > 0) {
      const avg = warmths.reduce((a, b) => a + b, 0) / warmths.length;
      warmthScore = Math.round(30 * (1 - Math.abs(avg - idealWarmth) / 4));
    }
  }

  // 3. Rain readiness (20 pts)
  const isRainy = weather
    ? weather.is_rainy_or_snowy === true || Number(weather.rain_probability) >= 0.5
    : false;
  let rainScore = 20;
  if (isRainy) {
    const hasWaterproofFootwear = footwear?.tags?.waterproof === true;
    // Waterproof outer layer: top_outer (jacket/raincoat) or optional wardrobe items
    const hasWaterproofOuter =
      topOuter?.tags?.waterproof === true ||
      optItems.some((o) => o?.tags?.waterproof === true);

    if (hasWaterproofFootwear && hasWaterproofOuter) rainScore = 20;
    else if (hasWaterproofFootwear || hasWaterproofOuter) rainScore = 10;
    else rainScore = 0;
  }

  // 4. Breathability (10 pts) — only penalised in heat
  let breathScore = 7;
  if (feelsLike !== null && !Number.isNaN(feelsLike) && feelsLike > 22) {
    const breaths = allWorn.map((it) => Number(it?.tags?.breathability) || 3);
    if (breaths.length > 0) {
      const avg = breaths.reduce((a, b) => a + b, 0) / breaths.length;
      breathScore = Math.round(((avg - 1) / 4) * 10);
    }
  }

  // Readiness score now out of 90 pts (comfort removed), normalise to 100
  const raw = slotScore + warmthScore + rainScore + breathScore;
  return Math.min(100, Math.max(0, Math.round(raw * (100 / 90))));
}

// GET /api/v1/recommendations/candidates
router.get('/candidates', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const activity = req.query.activity ? String(req.query.activity).trim() : undefined;
    const date = req.query.date ? String(req.query.date).trim() : undefined;
    const limitPerSlot = req.query.limit_per_slot ? parseInt(req.query.limit_per_slot, 10) : undefined;
    const lat = req.query.lat != null ? parseFloat(req.query.lat) : null;
    const lon = req.query.lon != null ? parseFloat(req.query.lon) : null;

    let weather = null;
    if (lat != null && lon != null && !Number.isNaN(lat) && !Number.isNaN(lon)) {
      try { weather = await getWeatherForRecommendation(lat, lon); }
      catch (e) { console.warn('Weather fetch failed:', e.message); }
    }

    const candidates = await getPreFilteredCandidates(userId, { activity, date, limitPerSlot, weather });

    return res.json({
      date: date || new Date().toISOString().slice(0, 10),
      activity: activity || null,
      candidates,
      counts: {
        top_inner: candidates.top_inner.length,
        top_outer: candidates.top_outer.length,
        bottom: candidates.bottom.length,
        footwear: candidates.footwear.length,
        optional: candidates.optional.length,
      },
      ...(weather ? { weather } : {}),
    });
  } catch (err) {
    console.error('GET /recommendations/candidates error:', err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to load candidates', status: 500 } });
  }
});

// POST /api/v1/recommendations
router.post('/', allowDemo, authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const body = req.body || {};
    const serverToday = new Date().toISOString().slice(0, 10);
    const date = body.date ? String(body.date).trim().slice(0, 10) : '';
    // Only today ±1 (time zones): any other date would just be a fresh, uncached Claude call.
    const dateOpt = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= shiftDate(serverToday, -1) && date <= shiftDate(serverToday, 1)
      ? date : serverToday;
    const rawActivity = String(body.activity || '').trim().toLowerCase();
    const activity = ACTIVITIES.has(rawActivity) ? rawActivity : 'casual';
    const location = body.location && typeof body.location === 'object' ? body.location : null;
    const lat = location?.lat != null ? parseFloat(location.lat) : null;
    const lon = location?.lon != null ? parseFloat(location.lon) : null;

    let weather = weatherFromClient(body.weather);
    if (!weather && lat != null && lon != null && !Number.isNaN(lat) && !Number.isNaN(lon)) {
      try { weather = await getWeatherForRecommendation(lat, lon); }
      catch (e) { console.warn('POST /recommendations: weather fetch failed:', e.message); }
    }

    const cacheKey = req.isDemo
      ? demoCacheKey(dateOpt, activity, lat, lon, weather, await demoWardrobeSig(userId))
      : null;
    if (cacheKey) {
      const cached = getDemoCached(cacheKey);
      if (cached) return res.json(cached);
    }

    if (!takeClaudeCall(userId, req.isDemo)) return tooManyClaudeCalls(res);

    const candidates = await getPreFilteredCandidates(userId, { activity, date: dateOpt, weather });

    const { outfit, accessories, explanation, alternatives, health_insights, activities } =
      await recommendOutfit({ candidates, weather, activity, date: dateOpt });

    const readiness_score = computeReadinessScore(outfit, candidates, weather);

    const responseBody = {
      recommendation_id: `rec_${randomBytes(9).toString('base64url')}`,
      date: dateOpt,
      outfit,
      accessories: accessories || [],
      explanation,
      alternatives: alternatives || [],
      health_insights: health_insights || [],
      activities: activities || [],
      readiness_score,
      ...(weather ? { weather } : {}),
    };
    if (cacheKey) setDemoCached(cacheKey, responseBody);
    return res.json(responseBody);
  } catch (err) {
    console.error('POST /recommendations error:', err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to build a recommendation', status: 500 } });
  }
});

module.exports = router;