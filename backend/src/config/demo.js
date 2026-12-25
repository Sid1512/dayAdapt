/**
 * Demo account config. The demo account is a normal Supabase user whose
 * email matches DEMO_EMAIL; the API treats it as read-only.
 */

function getDemoEmail() {
  const email = (process.env.DEMO_EMAIL || '').trim().toLowerCase();
  return email || null;
}

function getDemoCredentials() {
  const email = getDemoEmail();
  const password = process.env.DEMO_PASSWORD || '';
  return email && password ? { email, password } : null;
}

function isDemoEmail(email) {
  const demoEmail = getDemoEmail();
  return Boolean(demoEmail) && String(email || '').trim().toLowerCase() === demoEmail;
}

module.exports = { getDemoEmail, getDemoCredentials, isDemoEmail };
