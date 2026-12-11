const { randomUUID } = require('node:crypto');
const { getDatabase } = require('../database/sqlite');
const { ensure } = require('./store');

function list(userId) {
  return getDatabase().prepare('SELECT id, name, settings FROM workspace_views WHERE user_id = ? ORDER BY name')
    .all(userId).map(row => ({ ...row, settings: JSON.parse(row.settings) }));
}

function save(userId, { name, settings }) {
  ensure(typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 80, 'Name the view using 1–80 characters.');
  const { selectedId, search, type, layout, scope, depth, source, target } = settings || {};
  ensure([selectedId, source, target].every(id => typeof id === 'string' && id.length <= 500) &&
    typeof search === 'string' && search.length <= 120 &&
    ['ALL', 'SERVICE', 'APPLICATION', 'DATABASE', 'EXTERNAL'].includes(type) && ['LR', 'TB'].includes(layout) &&
    ['all', 'focus', 'path'].includes(scope) && Number.isInteger(depth) && depth >= 1 && depth <= 5,
  'Invalid saved view settings.');
  return getDatabase().transaction(() => {
    const db = getDatabase();
    ensure(db.prepare('SELECT COUNT(*) AS count FROM workspace_views WHERE user_id = ?').get(userId).count < 50,
      'You can save up to 50 personal views.', 409);
    ensure(!db.prepare('SELECT 1 FROM workspace_views WHERE user_id = ? AND name = ?').get(userId, name.trim()),
      'You already saved a view with this name.', 409);
    db.prepare('INSERT INTO workspace_views (id, user_id, name, settings) VALUES (?, ?, ?, ?)')
      .run(randomUUID(), userId, name.trim(), JSON.stringify({ selectedId, search, type, layout, scope, depth, source, target }));
    return list(userId);
  })();
}

function remove(userId, id) {
  const result = getDatabase().prepare('DELETE FROM workspace_views WHERE id = ? AND user_id = ?').run(id, userId);
  ensure(result.changes === 1, 'Saved view not found.', 404);
  return list(userId);
}

module.exports = { list, save, remove };
