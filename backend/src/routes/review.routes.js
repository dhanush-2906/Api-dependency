const express = require('express');
const versions = require('../reviews/store');
const { compareGraphs, markdown } = require('../reviews/compare');
const { importManifests, requireInput } = require('../reviews/topology');

const { compareContracts } = require('../reviews/contracts');
const { contractMarkdown, testCheck } = require('../reviews/contractReport');
const { importTelemetry, annotateConsumers } = require('../reviews/telemetry');

const { importKubernetes } = require('../reviews/kubernetes');
const { investigate } = require('../reviews/investigation');
const { topologySyncStatus } = require('../reviews/sync');

const audit = require('../accounts/audit');
const { requireRole } = require('../workspaceAccess');

const router = express.Router();
const editor = requireRole('editor');
const ifSaving = (req, res, next) => req.body.name === undefined ? next() : editor(req, res, next);
const route = handler => (req, res, next) => {
  try {
    res.json({ success: true, data: handler(req) });
  } catch (error) {
    next(error);
  }
};

router.get('/versions', route(() => versions.list()));
router.get('/versions/:id', route(req => versions.read(req.params.id)));
router.get('/sync', route(topologySyncStatus));
router.post('/snapshots', editor, route(req => {
  const source = versions.read(req.body.sourceId || 'live');
  if (req.body.revision && req.body.revision !== source.revision) {
    throw Object.assign(new Error('The source changed. Reload it before saving.'), { status: 409 });
  }
  return audit.change(req.actor, 'snapshot.saved', req.body.name, () => versions.save(req.body.name, 'snapshot', source.graph));
}));
router.post('/drafts', editor, route(req =>
  audit.change(req.actor, 'draft.created', req.body.name, () => versions.fork(req.body.sourceId || 'live', req.body.name))));
router.patch('/drafts/:id', editor, route(req =>
  audit.change(req.actor, 'draft.edited', req.params.id, () => versions.update(req.params.id, req.body.revision, req.body.edit))));
router.post('/imports', ifSaving, route(req => {
  const graph = importManifests(req.body.files);
  if (req.body.name !== undefined) return audit.change(req.actor, 'snapshot.imported', req.body.name, () => versions.save(req.body.name, 'snapshot', graph));
  return graph;
}));
router.post('/kubernetes', ifSaving, route(req => {
  const result = importKubernetes(req.body.files);
  if (req.body.name !== undefined) {
    return audit.change(req.actor, 'snapshot.kubernetes.imported', req.body.name, () =>
      versions.save(req.body.name, 'snapshot', result.graph));
  }
  return result;
}));
router.post('/contracts', route(req => {
  const { baseline, proposed, topologyId, providerId } = req.body;
  const report = compareContracts(baseline, proposed);
  if (providerId) {
    const topology = versions.read(topologyId || 'live');
    report.usage = annotateConsumers(report, topology.graph, providerId);
    report.usage.version = topology.name;
  }
  return { ...report, findings: report.findings.map(item => ({ ...item, testCheck: testCheck(item) })), markdown: contractMarkdown(report) };
}));
router.post('/telemetry', ifSaving, route(req => {
  const source = versions.read(req.body.sourceId || 'live');
  if (req.body.name !== undefined && req.body.revision !== source.revision) {
    throw Object.assign(new Error('The baseline changed. Preview the trace import again.'), { status: 409 });
  }
  const { graph, summary, sample } = importTelemetry(req.body.files, source.graph);
  if (req.body.name !== undefined) return audit.change(req.actor, 'snapshot.telemetry.saved', req.body.name, () => versions.save(req.body.name, 'snapshot', graph));
  return { graph, summary, sample, revision: source.revision };
}));
router.post('/investigate', route(req => {
  const version = versions.read(req.body.sourceId || 'live');
  return { version: version.name, ...investigate(version.graph, req.body.targets) };
}));
router.post('/apply/:id', editor, route(req =>
  audit.change(req.actor, 'topology.applied', req.params.id,
    () => versions.apply(req.params.id, req.body.liveRevision, req.body.versionRevision, req.actor))));
router.post('/notes', editor, route(req =>
  audit.change(req.actor, 'review.decision.recorded', req.body.proposed,
    () => versions.addNote(req.body.base, req.body.proposed, req.body.decision, req.body.note, req.actor.username))));
router.post('/requests', editor, route(req =>
  versions.requestReview(req.body.base, req.body.proposed, req.body.baseRevision, req.body.proposedRevision, req.actor)));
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
