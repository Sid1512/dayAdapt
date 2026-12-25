const { createClient } = require('@supabase/supabase-js');

let client = null;
let adminClient = null;

// Supabase API keys: the publishable key (sb_publishable_…) replaces the legacy
// anon key and the secret key (sb_secret_…) replaces the legacy service_role key.
// The legacy names are still read as a fallback.

/**
 * Regular client — uses the publishable key, respects Row Level Security.
 * Used for auth operations (signUp, signInWithPassword).
 */
function getClient() {
  if (client) return client;
  const url = process.env.SUPABASE_URL;
  const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !publishableKey) throw new Error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are required');
  client = createClient(url, publishableKey, { auth: { persistSession: false } });
  return client;
}

/**
 * Admin client — uses the secret key, bypasses Row Level Security.
 * Used for all server-side DB and Storage operations. Never expose it to a browser.
 */
function getAdminClient() {
  if (adminClient) return adminClient;
  const url = process.env.SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !secretKey) throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY are required');
  adminClient = createClient(url, secretKey, { auth: { persistSession: false } });
  return adminClient;
}

module.exports = { getClient, getAdminClient };
