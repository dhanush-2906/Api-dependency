const { createHash, timingSafeEqual } = require('node:crypto');

const digest = value => createHash('sha256').update(value).digest();

function workspaceAccess(password, production) {
  const expected = password && digest('operator:' + password);
  return (req, res, next) => {
    if (req.method === 'GET' && req.path === '/api/health') return next();
    if (!expected) {
      if (!production) return next();
      return res.status(503).json({ error: 'Workspace access is not configured.' });
    }
    const [scheme, token] = (req.get('authorization') || '').split(' ');
    if (scheme?.toLowerCase() !== 'basic' || !token ||
        !timingSafeEqual(expected, digest(Buffer.from(token, 'base64')))) {
      res.set('WWW-Authenticate', 'Basic realm="Dependency workspace", charset="UTF-8"');
      return res.status(401).send('Sign in to open the workspace.');
    }
    // Browsers may attach cached credentials to cross-origin requests.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('origin')) {
      let originHost;
      try { originHost = new URL(req.get('origin')).host; } catch {}
      if (originHost !== req.get('host')) return res.sendStatus(403);
    }
    res.set('Cache-Control', 'private, no-store');
    next();
  };
}

module.exports = workspaceAccess;
