const express = require('express');
const { randomBytes } = require('crypto');
const { getAdminClient } = require('../config/supabase');
const { authMiddleware } = require('../middleware/auth');
const { wearCounts } = require('../utils/wearCounts');

const router = express.Router();
const db = () => getAdminClient();

/** Saves the derived wear fields for one item from its full list of wear dates. */
function saveWearCounts(item, dates, today) {
  const { wear_history, times_worn_last_7_days, times_worn_last_30_days, last_worn_date } = wearCounts(dates, today);
  const update = { wear_history, times_worn_last_7_days, times_worn_last_30_days };
  // Shoes repeat freely: no stored date, so candidate sorting never rotates them by recency.
  if (item.category !== 'footwear') update.last_worn_date = last_worn_date;
  return db().from('wardrobe_items').update(update).eq('id', item.id);
}

// POST /api/v1/wear-log
router.post('/', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const { date, activity, item_ids } = req.body || {};
    const activityStr = activity ? String(activity).trim() : null;
    if (!Array.isArray(item_ids) || item_ids.length === 0) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'item_ids is required', status: 400 },
      });
    }

    const logDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))
      ? String(date)
      : new Date().toISOString().slice(0, 10);

    // Only the caller's own items can be logged.
    const { data: items, error: itemsErr } = await db()
      .from('wardrobe_items')
      .select('id, category, wear_history')
      .in('id', [...new Set(item_ids.map(String))])
      .eq('user_id', userId);
    if (itemsErr) throw new Error(itemsErr.message);
    const incomingIds = (items || []).map((it) => it.id);
    if (incomingIds.length === 0) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'None of these items are in your wardrobe', status: 400 },
      });
    }

    // One log row per user + date (unique index), merged when logging again.
    const { data: existing, error: fetchErr } = await db()
      .from('wear_logs')
      .select('id, item_ids, activities')
      .eq('user_id', userId)
      .eq('date', logDate)
      .maybeSingle();
    if (fetchErr) throw new Error(fetchErr.message);

    let logId;
    let newlyAddedIds; // only items not already logged that day

    if (existing) {
      const alreadyLogged = new Set((existing.item_ids || []).map(String));
      newlyAddedIds = incomingIds.filter((id) => !alreadyLogged.has(id));
      const existingActivities = Array.isArray(existing.activities) ? existing.activities : [];
      const mergedActivities = activityStr && !existingActivities.includes(activityStr)
        ? [...existingActivities, activityStr]
        : existingActivities;

      const { error: updateErr } = await db()
        .from('wear_logs')
        .update({ item_ids: [...alreadyLogged, ...newlyAddedIds], activities: mergedActivities })
        .eq('id', existing.id);
      if (updateErr) throw new Error(updateErr.message);
      logId = existing.id;
    } else {
      newlyAddedIds = incomingIds;
      logId = `log_${randomBytes(9).toString('base64url')}`;
      const { error: insertErr } = await db().from('wear_logs').insert({
        id: logId,
        user_id: userId,
        date: logDate,
        activities: activityStr ? [activityStr] : [],
        item_ids: incomingIds,
        created_at: new Date().toISOString(),
      });
      if (insertErr?.code === '23505') {
        // Another request created this day's log a moment ago (e.g. a double tap).
        return res.status(409).json({
          error: { code: 'ALREADY_LOGGING', message: 'This day is already being logged. Refresh and try again.', status: 409 },
        });
      }
      if (insertErr) throw new Error(insertErr.message);
    }

    const newlyAdded = new Set(newlyAddedIds);
    const results = await Promise.all(
      (items || [])
        .filter((item) => newlyAdded.has(item.id))
        .map((item) => saveWearCounts(item, [logDate, ...(item.wear_history || [])], logDate))
    );
    const failed = results.find((r) => r.error);
    if (failed) throw new Error(`Failed to update wear counts: ${failed.error.message}`);

    return res.status(201).json({ log_id: logId, date: logDate, items_logged: incomingIds.length });
  } catch (err) {
    console.error('POST /wear-log error:', err);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to log wear', status: 500 },
    });
  }
});

// PATCH /api/v1/wear-log/:log_id/remove-item
// Removes a single item from a log entry. If no items remain, deletes the log entirely.
router.patch('/:log_id/remove-item', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const logId = String(req.params.log_id || '');
    const { item_id } = req.body || {};
    if (!item_id) {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'item_id is required', status: 400 } });
    }

    const { data: log, error: fetchErr } = await db()
      .from('wear_logs').select('*').eq('id', logId).eq('user_id', userId).maybeSingle();
    if (fetchErr || !log) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Log entry not found', status: 404 } });
    }

    const remaining = (log.item_ids || []).filter((id) => String(id) !== String(item_id));
    const { error: writeErr } = remaining.length === 0
      ? await db().from('wear_logs').delete().eq('id', logId)
      : await db().from('wear_logs').update({ item_ids: remaining }).eq('id', logId);
    if (writeErr) throw new Error(writeErr.message);

    // Recompute the removed item's wear dates from the logs that are left
    const [{ data: remainingLogs, error: logsErr }, { data: itemData, error: itemErr }] = await Promise.all([
      db().from('wear_logs').select('item_ids, date').eq('user_id', userId),
      db().from('wardrobe_items').select('id, category').eq('id', String(item_id)).eq('user_id', userId).maybeSingle(),
    ]);
    if (logsErr || itemErr) throw new Error((logsErr || itemErr).message);

    if (itemData) {
      const dates = (remainingLogs || [])
        .filter((l) => (l.item_ids || []).map(String).includes(String(item_id)))
        .map((l) => l.date);
      const { error } = await saveWearCounts(itemData, dates, new Date().toISOString().slice(0, 10));
      if (error) throw new Error(error.message);
    }

    return res.status(200).json({ removed: item_id, log_id: logId, items_remaining: remaining.length });
  } catch (err) {
    console.error('PATCH /wear-log/remove-item error:', err);
    return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Failed to remove item', status: 500 } });
  }
});

// GET /api/v1/wear-log
router.get('/', authMiddleware, async (req, res) => {
  try {
    const userId = req.userId;
    const from = req.query.from ? String(req.query.from) : null;
    const to = req.query.to ? String(req.query.to) : null;
    const itemId = req.query.item_id ? String(req.query.item_id) : null;

    let query = db()
      .from('wear_logs')
      .select('*')
      .eq('user_id', userId)
      .order('date', { ascending: false });

    if (from) query = query.gte('date', from);
    if (to) query = query.lte('date', to);

    const { data: logs, error } = await query;
    if (error) throw new Error(error.message);

    let entries = logs || [];
    if (itemId) entries = entries.filter((e) => Array.isArray(e.item_ids) && e.item_ids.includes(itemId));

    // Resolve item names
    const referencedIds = [...new Set(entries.flatMap((e) => e.item_ids || []))];
    const names = new Map();
    if (referencedIds.length > 0) {
      const { data: wardrobeItems } = await db()
        .from('wardrobe_items')
        .select('id, name')
        .eq('user_id', userId)
        .in('id', referencedIds);
      (wardrobeItems || []).forEach((w) => names.set(w.id, w.name || 'Item'));
    }

    return res.json({
      entries: entries.map((e) => ({
        log_id: e.id,
        date: e.date,
        activities: Array.isArray(e.activities) ? e.activities : (e.activity ? [e.activity] : []),
        items: (e.item_ids || []).map((id) => ({ item_id: id, name: names.get(id) || 'Item' })),
      })),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Failed to load wear logs', status: 500 },
    });
  }
});

module.exports = router;