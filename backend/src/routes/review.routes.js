const express = require('express');
const versions = require('../reviews/store');
const { compareGraphs, markdown } = require('../reviews/compare');
const { importManifests, requireInput } = require('../reviews/topology');

const router = express.Router();
const route = handler => (req, res, next) => {
  try {
    res.json({ success: true, data: handler(req) });
  } catch (error) {
    next(error);
  }
};

router.get('/versions', route(() => versions.list()));
router.get('/versions/:id', route(req => versions.read(req.params.id)));
router.post('/snapshots', route(req => {
  const source = versions.read(req.body.sourceId || 'live');
  if (req.body.revision && req.body.revision !== source.revision) {
    throw Object.assign(new Error('The source changed. Reload it before saving.'), { status: 409 });
  }
  return versions.save(req.body.name, 'snapshot', source.graph);
}));
router.post('/drafts', route(req => versions.fork(req.body.sourceId || 'live', req.body.name)));
router.patch('/drafts/:id', route(req => versions.update(req.params.id, req.body.revision, req.body.edit)));
router.post('/imports', route(req => {
  const graph = importManifests(req.body.files);
  if (req.body.name !== undefined) return versions.save(req.body.name, 'snapshot', graph);
  return graph;
}));
router.post('/apply/:id', route(req => versions.apply(req.params.id, req.body.liveRevision, req.body.versionRevision)));
router.post('/notes', route(req =>
  versions.addNote(req.body.base, req.body.proposed, req.body.decision, req.body.note)));
router.get('/compare', route(req => {
  requireInput(typeof req.query.base === 'string' && typeof req.query.proposed === 'string', 'Choose two topology versions.');
  const base = versions.read(req.query.base);
  const proposed = versions.read(req.query.proposed);
  const diff = compareGraphs(base.graph, proposed.graph);
  const liveRevision = base.id === 'live' ? base.revision : versions.read('live').revision;
  const notes = versions.notes(base.id, proposed.id);
  return { base, proposed, diff, liveRevision, notes, markdown: markdown(diff, base, proposed) };
}));

module.exports = router;
