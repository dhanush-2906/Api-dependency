const { timingSafeEqual } = require('node:crypto');
const { digest, sessionDuration } = require('./accounts/credentials');
const accounts = require('./accounts/store');

const roleLevel = { viewer: 1, editor: 2, admin: 3 };
const local = { id: null, username: 'Local workspace', role: 'admin' };
const legacy = { id: null, username: 'Legacy operator', role: 'admin' };
const cookieName = production => production ? '__Host-dependency-session' : 'dependency-session';

function readSession(req, production) {
  const cookie = cookieName(production) + '=';
  return req.headers.cookie?.split(';').map(entry => entry.trim()).find(entry => entry.startsWith(cookie))?.slice(cookie.length);
}

function sessionCookie(res, token, production) {
  res.cookie(cookieName(production), token, {
    httpOnly: true, secure: production, sameSite: 'strict', path: '/',
    maxAge: token ? sessionDuration : 0
  });
}

function credentialsMatch(left, right) {
  return timingSafeEqual(Buffer.from(digest(left)), Buffer.from(digest(right)));
}

function checkOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) {
    if (req.get('sec-fetch-site') === 'cross-site') return res.status(403).json({ error: 'Use the workspace origin.' });
    return next();
  }
  try {
    const actual = new URL(origin);
    const configured = process.env.WORKSPACE_ORIGIN;
    if (configured ? actual.origin === configured : actual.host === req.get('host')) return next();
  } catch {}
  return res.status(403).json({ error: 'Use the workspace origin.' });
}

function workspaceAccess(password, production) {
  return (req, res, next) => {
    if (['GET', 'HEAD'].includes(req.method) && req.path === '/api/health') return next();
    res.set('Cache-Control', 'private, no-store');
    if (accounts.hasAccounts()) {
      const actor = accounts.authenticate(readSession(req, production));
      if (!actor) return res.status(401).json({ error: 'Sign in to open the workspace.' });
      req.actor = actor;
      return checkOrigin(req, res, next);
    }
    if (!password) {
      if (production) return res.status(503).json({ error: 'Workspace access is not configured.' });
      req.actor = local;
      return next();
    }
    const [scheme, value] = (req.get('authorization') || '').split(' ');
    if (scheme?.toLowerCase() !== 'basic' || !value ||
        !credentialsMatch(Buffer.from(value, 'base64'), 'operator:' + password)) {
      res.set('WWW-Authenticate', 'Basic realm="Dependency workspace", charset="UTF-8"');
      return res.status(401).send('Sign in to open the workspace.');
    }
    req.actor = legacy;
    return checkOrigin(req, res, next);
  };
}

function permits(actor, role) {
  return Boolean(actor && roleLevel[actor.role] >= roleLevel[role]);
}

function requireRole(role) {
  return (req, res, next) => {
    if (permits(req.actor, role)) return next();
    return res.status(403).json({ error: 'This action requires the ' + role + ' role.' });
  };
}

module.exports = Object.assign(workspaceAccess, {
  credentialsMatch, checkOrigin, readSession, sessionCookie, requireRole, permits, local, legacy
});
