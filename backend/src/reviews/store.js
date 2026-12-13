const { randomUUID } = require('node:crypto');
const { getDatabase } = require('../database/sqlite');
const dataset = require('../services/dataset.service');
const { revision } = require('./compare');
const { recipients, notifyTopology } = require('../accounts/notifications');
const audit = require('../accounts/audit');
const { editDraft, requireInput, text } = require('./topology');

const fields = 'id, name, kind, base_id AS baseId, created_at AS createdAt';
const current = () => ({ id: 'live', kind: 'live', name: 'Live workspace', graph: dataset.getGraph().toJSON() });

function read(id) {
  if (id === 'live') {
    const live = current();
    return { ...live, revision: revision(live.graph) };
  }
  const row = getDatabase().prepare('SELECT ' + fields + ', graph FROM topology_versions WHERE id = ?').get(id);
  if (!row) throw Object.assign(new Error('Topology version not found.'), { status: 404 });
  const graph = JSON.parse(row.graph);
  return { ...row, graph, revision: revision(graph) };
}

function save(name, kind, graph, baseId = null) {
  const id = randomUUID();
  getDatabase().prepare('INSERT INTO topology_versions VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, text(name, 'Version name'), kind, baseId, new Date().toISOString(), JSON.stringify(graph));
  return read(id);
}

function list() {
  return getDatabase().prepare('SELECT ' + fields + ' FROM topology_versions ORDER BY created_at DESC, rowid DESC').all();
}

function snapshotVersion(version) {
  return version.kind === 'snapshot' ? version : save(version.name, 'snapshot', version.graph);
}

function fork(id, name) {
  const db = getDatabase();
  return db.transaction(() => {
    const base = snapshotVersion(read(id));
    return save(name, 'draft', base.graph, base.id);
  })();
}

function requireRevision(graphRevision, expected) {
  if (graphRevision !== expected) {
    throw Object.assign(new Error('The topology has changed. Reload the review and try again.'), { status: 409 });
  }
}

function update(id, expected, edit) {
  return getDatabase().transaction(() => {
    const draft = read(id);
    if (draft.kind !== 'draft') throw Object.assign(new Error('Only drafts can be edited.'), { status: 409 });
    requireRevision(draft.revision, expected);
    const graph = editDraft(draft.graph, edit);
    getDatabase().prepare('UPDATE topology_versions SET graph = ? WHERE id = ?').run(JSON.stringify(graph), id);
    return read(id);
  })();
}

function requestReview(baseId, proposedId, expectedBase, expectedProposed, actor) {
  requireInput(typeof baseId === 'string' && typeof proposedId === 'string', 'Choose two topology versions.');
  const db = getDatabase();
  return db.transaction(() => {
    const base = read(baseId);
    const proposed = read(proposedId);
    requireRevision(base.revision, expectedBase);
    requireRevision(proposed.revision, expectedProposed);
    requireInput(proposed.kind !== 'live' && base.revision !== proposed.revision,
      'Choose a proposed topology with changes to request a review.');
    const key = [proposed.id, base.revision, proposed.revision];
    const existing = db.prepare(`
      SELECT recipient_count AS recipientCount FROM topology_review_requests
      WHERE proposed_version_id = ? AND baseline_revision = ? AND proposed_revision = ?
    `).get(...key);
    if (existing) return { status: 'already-requested', ...existing };
    const subscribers = recipients(base.graph, proposed.graph);
    if (!subscribers.size) return { status: 'no-subscribers', recipientCount: 0 };
    const stableBase = snapshotVersion(base);
    const stableProposed = snapshotVersion(proposed);
    audit.append(actor, 'review.requested', proposed.id);
    notifyTopology(subscribers, stableBase, stableProposed, actor, 'request');
    db.prepare('INSERT INTO topology_review_requests VALUES (?, ?, ?, ?)').run(...key, subscribers.size);
    return { status: 'requested', recipientCount: subscribers.size };
  }).immediate();
}

function apply(id, expectedLive, expectedVersion, actor) {
  return getDatabase().transaction(() => {
    const candidate = read(id);
    if (candidate.kind === 'live') throw Object.assign(new Error('Choose a saved topology.'), { status: 400 });
    const live = read('live');
    requireRevision(live.revision, expectedLive);
    requireRevision(candidate.revision, expectedVersion);
    const previous = save('Before applying ' + candidate.name.slice(0, 104), 'snapshot', live.graph);
    const subscribers = actor && live.revision !== candidate.revision ? recipients(live.graph, candidate.graph) : new Map();
    if (subscribers.size) {
      notifyTopology(subscribers, previous, snapshotVersion(candidate), actor, 'applied');
    }
    dataset.replaceTopology(candidate.graph);
    return { previousId: previous.id, appliedId: id };
  })();
}

function notes(base, proposed) {
  return getDatabase().prepare(`
    SELECT id, decision, note, actor, created_at AS createdAt
    FROM topology_review_notes
    WHERE base_id = ? AND proposed_id = ? ORDER BY id DESC LIMIT 100
  `).all(base, proposed);
}

function addNote(baseId, proposedId, decision, note, actor) {
  requireInput(read(baseId).kind === 'snapshot' && read(proposedId).kind === 'snapshot',
    'Save both sides as snapshots before recording a review decision.');
  requireInput(['comment', 'approved', 'changes requested'].includes(decision), 'Choose a review decision.');
  requireInput(typeof note === 'string' && note.trim().length > 0 && note.trim().length <= 2000,
    'Enter a note of up to 2,000 characters.');
  getDatabase().prepare(`
    INSERT INTO topology_review_notes (base_id, proposed_id, decision, note, created_at, actor)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(baseId, proposedId, decision, note.trim(), new Date().toISOString(), actor);
  return notes(baseId, proposedId);
}

module.exports = { read, save, list, fork, update, requestReview, apply, notes, addNote };
