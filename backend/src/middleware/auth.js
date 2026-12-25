const { getAdminClient } = require('../config/supabase');
const { isDemoEmail } = require('../config/demo');

/**
 * Put before authMiddleware on a non-GET route that the demo account may call
 * because it reads data without changing it (e.g. generating a recommendation).
 */
function allowDemo(req, res, next) {
  req.allowDemo = true;
  next();
}

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Missing or invalid token', status: 401 },
    });
  }

  try {
    // Verify the Supabase JWT by calling getUser — validates signature + expiry server-side
    const { data, error } = await getAdminClient().auth.getUser(token);
    if (error || !data?.user) {
      return res.status(401).json({
        error: { code: 'UNAUTHORIZED', message: 'Invalid or expired token', status: 401 },
      });
    }
    req.userId = data.user.id; // Supabase user UUID
    req.isDemo = isDemoEmail(data.user.email);
  } catch (err) {
    return res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Token verification failed', status: 401 },
    });
  }

  // The demo account is read-only so its data stays intact for every visitor.
  if (req.isDemo && req.method !== 'GET' && !req.allowDemo) {
    return res.status(403).json({
      error: {
        code: 'DEMO_READ_ONLY',
        message: 'The demo account is read-only. Create an account to save changes.',
        status: 403,
      },
    });
  }

  return next();
}

module.exports = { authMiddleware, allowDemo };
