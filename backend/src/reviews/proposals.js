const { randomUUID } = require('node:crypto');
const { getDatabase } = require('../database/sqlite');
const audit = require('../accounts/audit');
const versions = require('./store');

function remember(actor, graph) {
  const id = randomUUID();
  const db = getDatabase();
  db.prepare('DELETE FROM topology_proposals WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO topology_proposals VALUES (?, ?, ?, ?)')
    .run(id, actor.id, JSON.stringify(graph), Date.now() + 30 * 60 * 1000);
  return id;
}

function saveDraft(actor, id, name) {
  return audit.change(actor, 'copilot.graph.draft', name, () => {
    const db = getDatabase();
    const pending = db.prepare('SELECT graph FROM topology_proposals WHERE id = ? AND actor_id IS ? AND expires_at > ?')
      .get(id, actor.id, Date.now());
    if (!pending) throw Object.assign(new Error('The graph proposal expired or was already saved. Build a new preview.'), { status: 404 });
    const live = versions.read('live');
    const baseline = versions.save('Before ' + name.trim().slice(0, 110), 'snapshot', live.graph);
    const result = versions.save(name, 'draft', JSON.parse(pending.graph), baseline.id);
    db.prepare('DELETE FROM topology_proposals WHERE id = ?').run(id);
    return result;
  });
}

module.exports = { remember, saveDraft };
