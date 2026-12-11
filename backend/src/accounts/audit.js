const { getDatabase } = require('../database/sqlite');

function append(actor, action, subject = null) {
  getDatabase().prepare('INSERT INTO workspace_audit (actor, actor_id, action, subject, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(actor.username, actor.id, action, subject == null ? null : String(subject).slice(0, 240), new Date().toISOString());
}

// Both writes commit together. Place the audit insertion first so it cannot
// fail after the graph has been rebuilt from the mutation.
function change(actor, action, subject, mutate) {
  return getDatabase().transaction(() => {
    append(actor, action, subject);
    return mutate();
  })();
}

function list(before) {
  const db = getDatabase();
  return db.prepare(`
    SELECT id, actor, actor_id AS actorId, action, subject, created_at AS createdAt
    FROM workspace_audit WHERE id < ? ORDER BY id DESC LIMIT 51
  `).all(before);
}

module.exports = { append, change, list };
