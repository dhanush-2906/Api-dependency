const express = require('express');
const views = require('../accounts/views');
const notifications = require('../accounts/notifications');
const accounts = require('../accounts/store');
const audit = require('../accounts/audit');
const { checkOrigin, credentialsMatch, readSession, sessionCookie, requireRole, local, legacy } = require('../workspaceAccess');
const { hashPassword, verifyPassword, tokenPattern, validPassword } = require('../accounts/credentials');

function wrap(handler) {
  return async (req, res, next) => {
    try {
      const data = await handler(req, res);
      res.json({ success: true, data });
    } catch (error) { next(error); }
  };
}

// Bound concurrent password derivations and slow repeated failed attempts.
function rateLimit() {
  const entries = new Map();
  let active = 0;
  return handler => wrap(async (req, res) => {
    const now = Date.now();
    for (const [id, entry] of entries) if (entry.until <= now) entries.delete(id);
    const id = req.ip;
    let entry = entries.get(id);
    if (!entry) {
      accounts.ensure(entries.size < 1000, 'Too many sign-in attempts. Try again shortly.', 429);
      entry = { until: now + 5 * 60 * 1000, failures: 0 };
      entries.set(id, entry);
    }
    accounts.ensure(entry.failures < 12 && active < 4, 'Too many sign-in attempts. Try again shortly.', 429);
    active++;
    try {
      const result = await handler(req, res);
      if (!entry.failures && entries.get(id) === entry) entries.delete(id);
      return result;
    } catch (error) {
      if ([400, 401, 403].includes(error.status)) entry.failures++;
      throw error;
    } finally {
      active--;
    }
  });
}

function accountRoutes(password, production) {
  const router = express.Router();
  const limit = rateLimit();
  const requireJSON = (req, res, next) => req.is('application/json')
    ? next()
    : res.status(415).json({ error: 'Send JSON for account operations.' });
  const session = req => readSession(req, production);
  const signIn = (res, result) => {
    sessionCookie(res, result.session, production);
    return result.account;
  };
  const requireSession = (req, res, next) => {
    req.actor = accounts.authenticate(session(req));
    if (!req.actor) return res.status(401).json({ error: 'Sign in to open the workspace.' });
    next();
  };
  const admin = requireRole('admin');
  router.use((req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router.use(checkOrigin, express.json({ limit: '8kb' }));
  router.get('/session', wrap(req => {
    if (accounts.hasAccounts()) return { mode: 'accounts', account: accounts.authenticate(session(req)) };
    if (password) return { mode: 'setup', account: null };
    return production ? { mode: 'unconfigured', account: null } : { mode: 'local', account: local };
  }));
  router.post('/bootstrap', requireJSON, limit(async (req, res) => {
    accounts.ensure(!accounts.hasAccounts(), 'The first administrator already exists.', 409);
    accounts.ensure(password && typeof req.body.setupKey === 'string' && credentialsMatch(password, req.body.setupKey),
      'The workspace setup key is incorrect.', 403);
    accounts.ensure(validPassword(req.body.password), 'Choose a password with at least 12 characters and at most 128 bytes.');
    accounts.ensure(!credentialsMatch(password, req.body.password), 'Choose a password different from the workspace setup key.');
    return signIn(res, accounts.initializeAdmin(legacy, req.body.username, await hashPassword(req.body.password)));
  }));
  router.post('/login', requireJSON, limit(async (req, res) => {
    const { username, password: entered } = req.body;
    accounts.ensure(typeof entered === 'string' && Buffer.byteLength(entered) <= 128, 'The username or password is incorrect.', 401);
    const result = await accounts.login(username, entered);
    accounts.logout(session(req));
    return signIn(res, result);
  }));
  router.post('/activate', requireJSON, limit(async (req, res) => {
    const { code, password: entered } = req.body;
    accounts.ensure(typeof code === 'string' && tokenPattern.test(code), 'This setup link is invalid or expired.');
    accounts.ensure(validPassword(entered), 'Choose a password with at least 12 characters and at most 128 bytes.');
    const result = accounts.activate(code, await hashPassword(entered));
    accounts.logout(session(req));
    return signIn(res, result);
  }));
  router.post('/logout', requireJSON, wrap((req, res) => {
    accounts.logout(session(req));
    sessionCookie(res, '', production);
    return null;
  }));
  router.post('/password', requireSession, requireJSON, limit(async (req, res) => {
    const { currentPassword, password: entered } = req.body;
    accounts.ensure(validPassword(entered), 'Choose a password with at least 12 characters and at most 128 bytes.');
    const hash = accounts.find(req.actor.id)?.password_hash;
    accounts.ensure(typeof currentPassword === 'string' && Buffer.byteLength(currentPassword) <= 128 &&
      await verifyPassword(currentPassword, hash), 'The current password is incorrect.', 400);
    const replacement = await hashPassword(entered);
    accounts.ensure(accounts.authenticate(session(req)), 'Sign in again to change your password.', 401);
    return signIn(res, accounts.rotatePassword(req.actor, hash, replacement));
  }));
  router.get('/users', requireSession, admin, wrap(() => accounts.list()));
  router.post('/users', requireSession, admin, requireJSON, wrap(req => accounts.invite(req.actor, req.body.username, req.body.role)));
  router.patch('/users/:id', requireSession, admin, requireJSON, wrap(req => accounts.update(req.actor, req.params.id, req.body)));
  router.post('/users/:id/setup', requireSession, admin, requireJSON, wrap(req => accounts.reset(req.actor, req.params.id)));
  router.get('/views', requireSession, wrap(req => views.list(req.actor.id)));
  router.post('/views', requireSession, requireJSON, wrap(req => views.save(req.actor.id, req.body)));
  router.delete('/views/:id', requireSession, wrap(req => views.remove(req.actor.id, req.params.id)));
  router.get('/notifications', requireSession, wrap(req => notifications.inbox(req.actor.id)));
  router.post('/subscriptions', requireSession, requireJSON, wrap(req => notifications.subscribe(req.actor.id, req.body.team)));
  router.delete('/subscriptions/:team', requireSession, wrap(req => notifications.unsubscribe(req.actor.id, req.params.team)));
  router.post('/notifications/read', requireSession, requireJSON, wrap(req => notifications.markRead(req.actor.id, req.body.through)));
  router.get('/audit', requireSession, admin, wrap(req => {
    const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : Number(req.query.before);
    accounts.ensure(Number.isSafeInteger(before) && before > 0, 'Invalid audit cursor.');
    const rows = audit.list(before);
    return { events: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
  }));
  return router;
}

module.exports = accountRoutes;
