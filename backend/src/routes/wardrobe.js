const express = require('express');
const multer = require('multer');
const { randomBytes } = require('crypto');
const { getAdminClient } = require('../config/supabase');
const { authMiddleware } = require('../middleware/auth');
const { takeClaudeCall, tooManyClaudeCalls } = require('../middleware/claudeLimit');
const { detectClothingItem } = require('../services/vision');
const { uploadScanImage, removeScanImage } = require('../services/storage');
const { toApiItem, toDbItem } = require('../utils/wardrobeMapper');

const router = express.Router();
const db = () => getAdminClient();

const VALID_CATEGORIES = new Set(['top', 'bottom', 'footwear', 'accessory']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /^image\/(jpeg|png|jpg|webp)$/i.test(file.mimetype);
    if (ok) cb(null, true);
    else cb(new Error('Only JPEG, PNG, or WEBP images allowed'), false);
  },
});

// POST /api/v1/wardrobe/scan
// Identifies the item only. Nothing is stored: the photo is uploaded when the item is saved
// (POST /items), so abandoned scans leave no files behind.
router.post('/scan', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'image file is required', status: 400 },
      });
    }

    const userId = req.userId;
    if (!takeClaudeCall(userId, req.isDemo)) return tooManyClaudeCalls(res);
    const categoryHint = req.body.category_hint || null;
    const scanId = `scn_${randomBytes(9).toString('base64url')}`;
    const mimeType = req.file.mimetype || 'image/jpeg';
    const allowFallback = process.env.ALLOW_SCAN_FALLBACK !== 'false' && process.env.NODE_ENV !== 'production';

    let detected = null;
    try {
      detected = await detectClothingItem(req.file.buffer, mimeType, categoryHint);
    } catch (err) {
      if (!allowFallback) throw err;
      const fallbackCategory = normalizeCategory(categoryHint);
      detected = {
        name: fallbackDisplayName(fallbackCategory),
        description: 'Scanned in fallback mode (vision API unavailable).',
        category: fallbackCategory,
        tags: { warmth: 3, breathability: 3, waterproof: false, occasion: ['casual'], color: 'unknown' },
      };
    }

    return res.json({
      scan_id: scanId,
      status: 'complete',
      detected_item: {
        name: detected.name,
        description: detected.description || undefined,
        category: detected.category,
        layer: detected.layer ?? null,
        tags: detected.tags,
      },
    });
  } catch (err) {
    console.error('Wardrobe scan error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Scan failed', status: 500 },
    });
  }
});

function normalizeCategory(hint) {
  const raw = String(hint || '').trim().toLowerCase();
  return VALID_CATEGORIES.has(raw) ? raw : 'top';
}

function fallbackDisplayName(category) {
  const names = { top: 'Scanned Top', bottom: 'Scanned Bottom', footwear: 'Scanned Footwear', accessory: 'Scanned Accessory' };
  return names[category] || 'Scanned Item';
}

// GET /api/v1/wardrobe
router.get('/', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const category = req.query.category ? String(req.query.category).trim() : null;
    const occasion = req.query.occasion ? String(req.query.occasion).trim() : null;
    const limit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 50), 200);
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

    let query = db()
      .from('wardrobe_items')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order('added_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (category) query = query.eq('category', category);
    // Postgres JSON array contains: tags->'occasion' @> '["value"]'
    if (occasion) query = query.contains('tags->occasion', [occasion]);

    const { data, error, count } = await query;
    if (error) throw new Error(error.message);

    return res.json({ total: count ?? data.length, items: (data || []).map(toApiItem) });
  } catch (err) {
    console.error('GET /wardrobe error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to list wardrobe', status: 500 },
    });
  }
});

// POST /api/v1/wardrobe/items
// JSON with image_url, or multipart with an `image` file plus the item as JSON in an `item` field.
router.post('/items', authMiddleware, upload.single('image'), async (req, res) => {
  let uploadedUrl = null;
  try {
    const userId = req.userId;
    let body = req.body || {};
    if (req.file) {
      try { body = JSON.parse(req.body.item || '{}'); }
      catch { return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'item must be JSON', status: 400 } }); }
    }
    const name = body.name != null ? String(body.name).trim() : '';
    const category = body.category != null ? String(body.category).trim().toLowerCase() : '';
    let imageUrl = body.image_url != null ? String(body.image_url).trim() : '';
    const tags = body.tags && typeof body.tags === 'object' ? body.tags : {};
    const layer = category === 'top' && (body.layer === 'inner' || body.layer === 'outer')
      ? body.layer : null;

    if (!name) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'name is required', status: 400 } });
    if (!category || !VALID_CATEGORIES.has(category)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: `category must be one of: ${[...VALID_CATEGORIES].join(', ')}`, status: 400 } });
    if (!imageUrl && !req.file) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'image or image_url is required', status: 400 } });

    const itemId = `itm_${randomBytes(9).toString('base64url')}`;
    if (req.file) {
      uploadedUrl = await uploadScanImage(userId, itemId, req.file.buffer, req.file.mimetype || 'image/jpeg');
      imageUrl = uploadedUrl;
    }
    const doc = toDbItem(userId, itemId, {
      ...body, name, category, layer, image_url: imageUrl,
      tags: {
        warmth: clamp(tags.warmth, 1, 5),
        breathability: clamp(tags.breathability, 1, 5),
        waterproof: Boolean(tags.waterproof),
        occasion: Array.isArray(tags.occasion) ? tags.occasion : [tags.occasion || 'casual'].filter(Boolean),
        color: String(tags.color || 'unknown').trim(),
      },
    });

    const { data, error } = await db().from('wardrobe_items').insert(doc).select().single();
    if (error) throw new Error(error.message);

    return res.status(201).json(toApiItem(data));
  } catch (err) {
    if (uploadedUrl) await removeScanImage(uploadedUrl); // don't leave a photo for an item that wasn't saved
    console.error('POST /wardrobe/items error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to add item', status: 500 },
    });
  }
});

// GET /api/v1/wardrobe/items/:item_id
router.get('/items/:item_id', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const itemId = String(req.params.item_id || '');
    const { data, error } = await db().from('wardrobe_items').select('*').eq('id', itemId).single();
    if (error || !data) return res.status(404).json({ error: { code: 'ITEM_NOT_FOUND', message: 'No wardrobe item found', status: 404 } });
    if (data.user_id !== userId) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Item does not belong to user', status: 403 } });
    return res.json(toApiItem(data));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to get item', status: 500 } });
  }
});

// PATCH /api/v1/wardrobe/items/:item_id
router.patch('/items/:item_id', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const itemId = String(req.params.item_id || '');
    const { data: current, error: fetchErr } = await db().from('wardrobe_items').select('*').eq('id', itemId).single();
    if (fetchErr || !current) return res.status(404).json({ error: { code: 'ITEM_NOT_FOUND', message: 'No wardrobe item found', status: 404 } });
    if (current.user_id !== userId) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Item does not belong to user', status: 403 } });

    const body = req.body || {};
    const next = { ...current };
    if (body.name != null) next.name = String(body.name).trim();
    if (body.description != null) next.description = String(body.description).trim();
    if (body.category != null) {
      const cat = String(body.category).trim().toLowerCase();
      if (!VALID_CATEGORIES.has(cat)) return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid category', status: 400 } });
      next.category = cat;
    }
    // Update layer — only valid for tops, must be cleared for other categories
    if (body.layer !== undefined) {
      const cat = next.category;
      next.layer = cat === 'top' && (body.layer === 'inner' || body.layer === 'outer')
        ? body.layer
        : null;
    }
    if (body.tags && typeof body.tags === 'object') next.tags = { ...(current.tags || {}), ...body.tags };

    const { data, error } = await db().from('wardrobe_items').update(next).eq('id', itemId).select().single();
    if (error) throw new Error(error.message);
    return res.json(toApiItem(data));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to update item', status: 500 } });
  }
});

// DELETE /api/v1/wardrobe/items/:item_id
router.delete('/items/:item_id', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const itemId = String(req.params.item_id || '');
    const { data, error: fetchErr } = await db().from('wardrobe_items').select('user_id, image_url').eq('id', itemId).single();
    if (fetchErr || !data) return res.status(404).json({ error: { code: 'ITEM_NOT_FOUND', message: 'No wardrobe item found', status: 404 } });
    if (data.user_id !== userId) return res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Item does not belong to user', status: 403 } });
    const { error } = await db().from('wardrobe_items').delete().eq('id', itemId);
    if (error) throw new Error(error.message);
    // Remove the photo unless another item still uses it (the demo account shares photos).
    if (data.image_url) {
      const { count } = await db().from('wardrobe_items').select('id', { count: 'exact', head: true }).eq('image_url', data.image_url);
      if (count === 0) await removeScanImage(data.image_url);
    }
    return res.status(204).send();
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to delete item', status: 500 } });
  }
});

function clamp(val, min, max) {
  const n = Number(val);
  if (Number.isNaN(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

module.exports = router;