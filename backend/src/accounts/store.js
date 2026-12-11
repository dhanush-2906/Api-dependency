const { randomUUID } = require('node:crypto');
const { getDatabase } = require('../database/sqlite');
const { token, digest, tokenPattern, sessionDuration, verifyPassword } = require('./credentials');
const audit = require('./audit');

const roles = ['viewer', 'editor', 'admin'];

function ensure(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().slice(0, 100) : '';
}

function identity(account) {
  return { id: account.id, username: account.username, role: account.role };
}

const hasAccounts = () => Boolean(getDatabase().prepare('SELECT 1 FROM workspace_users LIMIT 1').get());
const find = id => getDatabase().prepare('SELECT * FROM workspace_users WHERE id = ?').get(id);

function issueSession(id) {
  const db = getDatabase();
  const session = token();
  const now = Date.now();
  db.prepare('DELETE FROM workspace_sessions WHERE expires_at <= ?').run(now);
  db.prepare('INSERT INTO workspace_sessions VALUES (?, ?, ?)').run(digest(session), id, now + sessionDuration);
  return session;
}

function authenticate(session) {
  if (!tokenPattern.test(session || '')) return null;
  return getDatabase().prepare(`
    SELECT u.id, u.username, u.role FROM workspace_sessions s
    JOIN workspace_users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.enabled = 1
  `).get(digest(session), Date.now()) || null;
}

async function login(username, password) {
  const account = getDatabase().prepare('SELECT * FROM workspace_users WHERE username = ?').get(normalizeUsername(username));
  const valid = await verifyPassword(password, account?.enabled ? account.password_hash : null);
  ensure(valid, 'The username or password is incorrect.', 401);
  const latest = find(account.id);
  ensure(latest?.enabled && latest.password_hash === account.password_hash, 'Sign in again using the current password.', 401);
  return { account: identity(latest), session: issueSession(latest.id) };
}

function revoke(id) {
  getDatabase().prepare('DELETE FROM workspace_sessions WHERE user_id = ?').run(id);
}

function logout(session) {
  if (tokenPattern.test(session || '')) getDatabase().prepare('DELETE FROM workspace_sessions WHERE token_hash = ?').run(digest(session));
}

function insert(username, role, passwordHash) {
  username = normalizeUsername(username);
  ensure(/^[a-z0-9][a-z0-9._-]{2,47}$/.test(username), 'Use 3–48 lowercase letters, digits, dots, underscores, or hyphens for the username.');
  ensure(roles.includes(role), 'Choose a workspace role.');
  ensure(!getDatabase().prepare('SELECT 1 FROM workspace_users WHERE username = ?').get(username), 'This username is already taken.', 409);
  const id = randomUUID();
  getDatabase().prepare('INSERT INTO workspace_users (id, username, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, username, role, passwordHash, new Date().toISOString());
  return identity(find(id));
}

function initializeAdmin(actor, username, passwordHash) {
  return audit.change(actor, 'account.bootstrap', normalizeUsername(username), () => {
    ensure(!hasAccounts(), 'The first administrator already exists.', 409);
    const account = insert(username, 'admin', passwordHash);
    return { account, session: issueSession(account.id) };
  });
}

function setupCode(id) {
  const code = token();
  const expires = Date.now() + 24 * 60 * 60 * 1000;
  getDatabase().prepare('UPDATE workspace_users SET setup_hash = ?, setup_expires = ? WHERE id = ?')
    .run(digest(code), expires, id);
  return { code, expiresAt: new Date(expires).toISOString() };
}

function invite(actor, username, role) {
  return audit.change(actor, 'account.invite', normalizeUsername(username), () => {
    const account = insert(username, role, null);
    return { account, ...setupCode(account.id) };
  });
}

function activate(code, passwordHash) {
  ensure(typeof code === 'string' && tokenPattern.test(code), 'This setup link is invalid or expired.', 400);
  const db = getDatabase();
  return db.transaction(() => {
    const account = db.prepare('SELECT * FROM workspace_users WHERE setup_hash = ? AND setup_expires > ? AND enabled = 1')
      .get(digest(code), Date.now());
    ensure(account, 'This setup link is invalid or expired.', 400);
    audit.append(identity(account), 'account.activate', account.username);
    db.prepare('UPDATE workspace_users SET setup_hash = NULL, setup_expires = NULL, password_hash = ? WHERE id = ?')
      .run(passwordHash, account.id);
    revoke(account.id);
    return { account: identity(account), session: issueSession(account.id) };
  })();
}

function rotatePassword(actor, verifiedHash, passwordHash) {
  return audit.change(actor, 'account.password.changed', actor.username, () => {
    const current = find(actor.id);
    ensure(current?.enabled && current.password_hash === verifiedHash, 'Sign in again using the current password.', 401);
    getDatabase().prepare('UPDATE workspace_users SET password_hash = ?, setup_hash = NULL, setup_expires = NULL WHERE id = ?')
      .run(passwordHash, actor.id);
    revoke(actor.id);
    return { account: identity(current), session: issueSession(actor.id) };
  });
}

function list() {
  return getDatabase().prepare(`
    SELECT id, username, role, enabled, password_hash IS NOT NULL AS activated, created_at AS createdAt
    FROM workspace_users ORDER BY username
  `).all().map(row => ({ ...row, enabled: Boolean(row.enabled), activated: Boolean(row.activated) }));
}

function keepAdministrator(id) {
  ensure(getDatabase().prepare(`
    SELECT 1 FROM workspace_users WHERE id != ? AND role = 'admin' AND enabled = 1 AND password_hash IS NOT NULL LIMIT 1
  `).get(id), 'Keep at least one active administrator with a password.', 409);
}

function update(actor, id, { role, enabled }) {
  const db = getDatabase();
  return db.transaction(() => {
    const account = find(id);
    ensure(account, 'Account not found.', 404);
    ensure(roles.includes(role) && typeof enabled === 'boolean', 'Choose a role and account status.');
    if (account.role === 'admin' && account.enabled && account.password_hash && (role !== 'admin' || !enabled)) keepAdministrator(id);
    if (account.role !== role || Boolean(account.enabled) !== enabled) {
      audit.append(actor, 'account.access.changed', account.username + ' · ' + account.role + ' → ' + role + ' · ' + (enabled ? 'enabled' : 'disabled'));
      db.prepare(`
        UPDATE workspace_users SET role = ?, enabled = ?,
          setup_hash = CASE WHEN ? THEN setup_hash ELSE NULL END,
          setup_expires = CASE WHEN ? THEN setup_expires ELSE NULL END WHERE id = ?
      `).run(role, Number(enabled), Number(enabled), Number(enabled), id);
      if (!enabled) revoke(id);
    }
    return list();
  })();
}

function reset(actor, id) {
  const db = getDatabase();
  return db.transaction(() => {
    const account = find(id);
    ensure(account?.enabled, 'Choose an enabled account.', 404);
    if (account.role === 'admin' && account.password_hash) keepAdministrator(id);
    audit.append(actor, 'account.setup.issued', account.username);
    db.prepare('UPDATE workspace_users SET password_hash = NULL WHERE id = ?').run(id);
    revoke(id);
    return { account: identity(account), ...setupCode(id) };
  })();
}

// Recovery is available only to an operator with direct database access.
function recoverAdministrator(username, passwordHash) {
  const db = getDatabase();
  const account = db.prepare('SELECT * FROM workspace_users WHERE username = ?').get(normalizeUsername(username));
  ensure(account?.role === 'admin' && account.enabled, 'Choose an enabled administrator.');
  const actor = { username: 'Server operator', id: null };
  return audit.change(actor, 'account.admin.recovered', account.username, () => {
    const current = find(account.id);
    ensure(current?.role === 'admin' && current.enabled, 'Choose an enabled administrator.');
    db.prepare('UPDATE workspace_users SET password_hash = ?, setup_hash = NULL, setup_expires = NULL WHERE id = ?')
      .run(passwordHash, current.id);
    revoke(current.id);
  });
}

module.exports = { ensure, identity, hasAccounts, find, authenticate, login, logout,
  initializeAdmin, invite, activate, rotatePassword, list, update, reset, recoverAdministrator };
