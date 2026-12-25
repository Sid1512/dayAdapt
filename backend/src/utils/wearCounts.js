/**
 * The one wear-count rule: from an item's wear dates (YYYY-MM-DD), measured
 * from `today`. Counts are always derived from the dates, never trusted from
 * stored counters, so they drop off as days pass without new logs.
 */
function shiftDate(dateStr, days) {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function wearCounts(dates, today) {
  const history = [...new Set((Array.isArray(dates) ? dates : []).map((d) => String(d).slice(0, 10)))]
    .sort((a, b) => b.localeCompare(a))
    .slice(0, 60);
  const cutoff7 = shiftDate(today, -6);
  const cutoff30 = shiftDate(today, -29);
  const upToToday = history.filter((d) => d <= today);
  return {
    wear_history: history,
    times_worn_last_7_days: upToToday.filter((d) => d >= cutoff7).length,
    times_worn_last_30_days: upToToday.filter((d) => d >= cutoff30).length,
    last_worn_date: history[0] || null,
  };
}

module.exports = { wearCounts, shiftDate };
