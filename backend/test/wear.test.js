const test = require('node:test');
const assert = require('node:assert/strict');
const { wearCounts } = require('../src/utils/wearCounts');
const { applyWeeklyWearFilter } = require('../src/services/prefilter');

test('wear counts are measured from the given day, so old wears drop off', () => {
  const c = wearCounts(['2026-12-01', '2026-12-20', '2026-12-24', '2026-12-24'], '2026-12-24');
  assert.equal(c.times_worn_last_7_days, 2); // 12-20 and 12-24 (duplicate date counted once)
  assert.equal(c.times_worn_last_30_days, 3);
  assert.equal(c.last_worn_date, '2026-12-24');
  assert.deepEqual(c.wear_history, ['2026-12-24', '2026-12-20', '2026-12-01']);
});

test('logging a past day keeps history sorted and last worn date the newest', () => {
  const c = wearCounts(['2026-12-10', '2026-12-24'], '2026-12-10');
  assert.equal(c.last_worn_date, '2026-12-24');
  assert.deepEqual(c.wear_history, ['2026-12-24', '2026-12-10']);
});

test('an item worn twice three weeks ago is a candidate again', () => {
  const item = (id, wear_history) => ({ id, wear_history, times_worn_last_7_days: 2 }); // stale stored counter
  const rows = [
    item('old', ['2026-12-01', '2026-12-02']),
    item('a', []), item('b', []), item('c', []),
    item('recent', ['2026-12-22', '2026-12-23']),
  ];
  const kept = applyWeeklyWearFilter(rows, 2, '2026-12-24').map((r) => r.id);
  assert.deepEqual(kept, ['old', 'a', 'b', 'c']);
});
