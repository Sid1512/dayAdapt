/**
 * Generates a believable recent wear history for the demo account, so the
 * outfit history and insights pages always have data. The history ends
 * yesterday and is regenerated when it goes stale.
 *
 * Log ids are derived from the date, so generation is idempotent: two
 * visitors triggering it at the same time write the same rows.
 */

const { getAdminClient } = require('../config/supabase');

const db = () => getAdminClient();
const HISTORY_DAYS = 21;

function isoDate(d) {
  return d.toISOString().slice(0, 10);
}

function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDate(d);
}

// Small seeded PRNG so a given date always produces the same outfit.
function rngFor(seedStr) {
  let h = 2166136261;
  for (const ch of seedStr) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const OCCASION_TAGS = {
  work: ['work', 'office', 'formal', 'smart_casual'],
  gym: ['athletic'],
  party: ['party', 'formal', 'smart_casual'],
  casual: null,
};

function pick(items, activity, rand) {
  if (items.length === 0) return null;
  const tags = OCCASION_TAGS[activity];
  const matching = tags
    ? items.filter((it) => (it.tags?.occasion || []).some((o) => tags.includes(String(o).toLowerCase())))
    : items;
  const pool = matching.length > 0 ? matching : items;
  return pool[Math.floor(rand() * pool.length)];
}

function chooseActivity(dateStr, rand) {
  const day = new Date(`${dateStr}T12:00:00Z`).getUTCDay();
  const weekend = day === 0 || day === 6;
  const r = rand();
  if (weekend) return r < 0.6 ? 'casual' : r < 0.85 ? 'party' : 'gym';
  return r < 0.5 ? 'work' : r < 0.8 ? 'casual' : 'gym';
}

function buildLogs(items, endDate) {
  const tops = items.filter((it) => it.category === 'top');
  const inner = tops.filter((it) => it.layer !== 'outer');
  const outer = tops.filter((it) => it.layer === 'outer');
  const bottoms = items.filter((it) => it.category === 'bottom');
  const shoes = items.filter((it) => it.category === 'footwear');
  const accessories = items.filter((it) => it.category === 'accessory');

  const logs = [];
  for (let i = HISTORY_DAYS - 1; i >= 0; i -= 1) {
    const date = addDays(endDate, -i);
    const rand = rngFor(date);
    if (rand() < 0.15) continue; // some days go unlogged
    const activity = chooseActivity(date, rand);
    const outfit = [
      pick(inner, activity, rand),
      pick(bottoms, activity, rand),
      pick(shoes, activity, rand),
      rand() < 0.5 ? pick(outer, activity, rand) : null,
      rand() < 0.25 ? pick(accessories, activity, rand) : null,
    ].filter(Boolean);
    if (outfit.length === 0) continue;
    logs.push({ date, activity, item_ids: [...new Set(outfit.map((it) => it.id))] });
  }
  return logs;
}

/**
 * Replace the demo account's wear logs with a fresh history ending yesterday
 * (relative to `today`), and recompute every item's wear counters.
 */
async function regenerateDemoHistory(userId, today = isoDate(new Date())) {
  const { data: items, error: itemsErr } = await db()
    .from('wardrobe_items')
    .select('id, category, layer, tags')
    .eq('user_id', userId);
  if (itemsErr) throw new Error(itemsErr.message);

  const endDate = addDays(today, -1);
  const logs = buildLogs(items || [], endDate);

  const { error: delErr } = await db().from('wear_logs').delete().eq('user_id', userId);
  if (delErr) throw new Error(delErr.message);

  if (logs.length > 0) {
    const rows = logs.map((l) => ({
      id: `log_demo_${l.date}`,
      user_id: userId,
      date: l.date,
      activities: [l.activity],
      item_ids: l.item_ids,
      created_at: `${l.date}T18:00:00Z`,
    }));
    const { error: insErr } = await db().from('wear_logs').upsert(rows);
    if (insErr) throw new Error(insErr.message);
  }

  const cutoff7 = addDays(today, -6);
  const cutoff30 = addDays(today, -29);
  const results = await Promise.all((items || []).map((item) => {
    const dates = logs
      .filter((l) => l.item_ids.includes(item.id))
      .map((l) => l.date)
      .sort((a, b) => b.localeCompare(a));
    return db().from('wardrobe_items').update({
      wear_history: dates,
      times_worn_last_7_days: dates.filter((d) => d >= cutoff7).length,
      times_worn_last_30_days: dates.filter((d) => d >= cutoff30).length,
      last_worn_date: item.category === 'footwear' ? null : (dates[0] || null),
    }).eq('id', item.id);
  }));
  const failed = results.find((r) => r.error);
  if (failed) throw new Error(failed.error.message);

  return { logs: logs.length, items: (items || []).length };
}

/** Regenerate only if the newest demo log is older than yesterday. */
async function refreshDemoHistoryIfStale(userId, today = isoDate(new Date())) {
  const { data, error } = await db()
    .from('wear_logs')
    .select('date')
    .eq('user_id', userId)
    .order('date', { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const newest = data?.[0]?.date ? String(data[0].date).slice(0, 10) : null;
  if (newest && newest >= addDays(today, -1)) return null;
  return regenerateDemoHistory(userId, today);
}

module.exports = { regenerateDemoHistory, refreshDemoHistoryIfStale };
