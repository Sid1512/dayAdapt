const express = require('express');
const { getClient, getAdminClient } = require('../config/supabase');
const { getDemoCredentials, isDemoEmail } = require('../config/demo');
const { refreshDemoHistoryIfStale } = require('../services/demoHistory');

const router = express.Router();

// Access tokens expire after about an hour; the refresh token gets a new one (POST /auth/refresh).
function sessionTokens(session) {
  return { token: session.access_token, refresh_token: session.refresh_token };
}

// POST /api/v1/auth/register
router.post('/register', async (req, res) => {
  try {
    const { email, password, name } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'email and password are required', status: 400 },
      });
    }

    // Supabase Auth handles hashing, duplicate detection, and JWT issuance
    const { data, error } = await getClient().auth.signUp({ email, password });
    if (error) {
      const isExists = error.message?.toLowerCase().includes('already registered');
      return res.status(400).json({
        error: {
          code: isExists ? 'EMAIL_EXISTS' : 'REGISTRATION_FAILED',
          message: isExists ? 'An account with this email already exists.' : error.message,
          status: 400,
        },
      });
    }

    const userId = data.user.id;

    // Store display name in our profiles table; every other endpoint needs this row.
    const profile = { id: userId, email: email.trim().toLowerCase() };
    if (name) profile.name = String(name).trim();
    const { error: profileErr } = await getAdminClient().from('profiles').upsert(profile);
    if (profileErr) throw new Error(`Profile save failed: ${profileErr.message}`);

    // No session means Supabase wants the email confirmed before the first login.
    if (!data.session) {
      return res.status(201).json({ user_id: userId, token: null, needs_confirmation: true });
    }
    return res.status(201).json({ user_id: userId, ...sessionTokens(data.session) });
  } catch (err) {
    console.error('Register error:', err);
    return res.status(500).json({
      error: { code: 'REGISTRATION_FAILED', message: 'Registration failed', status: 500 },
    });
  }
});

// POST /api/v1/auth/login
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: 'email and password are required', status: 400 },
      });
    }

    const { data, error } = await getClient().auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Invalid email or password', status: 401 },
      });
    }

    return res.json({ user_id: data.user.id, ...sessionTokens(data.session) });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({
      error: { code: 'LOGIN_FAILED', message: 'Login failed', status: 500 },
    });
  }
});

// POST /api/v1/auth/demo
// Signs in to the shared read-only demo account (credentials stay server-side).
router.post('/demo', async (req, res) => {
  const creds = getDemoCredentials();
  if (!creds) {
    return res.status(503).json({
      error: { code: 'DEMO_UNAVAILABLE', message: 'The demo is not available right now.', status: 503 },
    });
  }
  try {
    const { data, error } = await getClient().auth.signInWithPassword(creds);
    if (error || !data.session) {
      console.error('Demo login failed:', error?.message);
      return res.status(503).json({
        error: { code: 'DEMO_UNAVAILABLE', message: 'The demo is not available right now.', status: 503 },
      });
    }
    try {
      await refreshDemoHistoryIfStale(data.user.id);
    } catch (err) {
      console.error('Demo history refresh failed:', err.message);
    }
    return res.json({ user_id: data.user.id, ...sessionTokens(data.session), is_demo: true });
  } catch (err) {
    console.error('Demo login error:', err);
    return res.status(503).json({
      error: { code: 'DEMO_UNAVAILABLE', message: 'The demo is not available right now.', status: 503 },
    });
  }
});

// POST /api/v1/auth/refresh
router.post('/refresh', async (req, res) => {
  const refreshToken = req.body?.refresh_token;
  if (!refreshToken) {
    return res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'refresh_token is required', status: 400 },
    });
  }
  try {
    const { data, error } = await getClient().auth.refreshSession({ refresh_token: String(refreshToken) });
    if (error || !data.session) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Session expired. Please log in again.', status: 401 },
      });
    }
    return res.json({ user_id: data.user.id, ...sessionTokens(data.session) });
  } catch (err) {
    console.error('Refresh error:', err);
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Session expired. Please log in again.', status: 401 },
    });
  }
});

// GET /api/v1/auth/me
router.get('/me', async (req, res) => {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token', status: 401 },
    });
  }
  try {
    const { data, error } = await getAdminClient().auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token', status: 401 },
      });
    }
    return res.json({ user_id: data.user.id, is_demo: isDemoEmail(data.user.email) });
  } catch {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token', status: 401 },
    });
  }
});

module.exports = router;
