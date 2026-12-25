/**
 * Daily cap on paid Claude calls per user, so open sign-up and the public
 * demo can't run up the bill. The demo account is shared by every visitor,
 * so it gets a larger cap (its recommendations are cached, see recommendations.js).
 *
 * shortcut: counts live in this process's memory and reset on restart; move them
 * to the database if the API ever runs on more than one instance.
 */
const USER_DAILY_LIMIT = Number(process.env.CLAUDE_DAILY_LIMIT_PER_USER) || 40;
const DEMO_DAILY_LIMIT = Number(process.env.CLAUDE_DAILY_LIMIT_DEMO) || 200;

let day = '';
let used = new Map();

/** Records one Claude call for this user; returns false when today's cap is reached. */
function takeClaudeCall(userId, isDemo) {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) { day = today; used = new Map(); }
  const count = used.get(userId) || 0;
  if (count >= (isDemo ? DEMO_DAILY_LIMIT : USER_DAILY_LIMIT)) return false;
  used.set(userId, count + 1);
  return true;
}

function tooManyClaudeCalls(res) {
  return res.status(429).json({
    error: { code: 'DAILY_LIMIT', message: 'Daily limit reached for AI requests. Try again tomorrow.', status: 429 },
  });
}

module.exports = { takeClaudeCall, tooManyClaudeCalls };
