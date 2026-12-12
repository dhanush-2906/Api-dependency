const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const { lstat, open, readdir } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const config = require('../config');
const { getDatabase } = require('../database/sqlite');
const versions = require('./store');
const { compareGraphs, revision } = require('./compare');
const { importKubernetes } = require('./kubernetes');
const { importTelemetry } = require('./telemetry');

const sources = [
  { key: 'kubernetes', name: 'Kubernetes', extension: /\.ya?ml$/i, limit: 100 },
  { key: 'telemetry', name: 'OTLP traces', extension: /\.json$/i, limit: 20 }
];
const byteLimit = 8 * 1024 * 1024;
const intervalSeconds = Number.isInteger(config.topologySyncInterval) &&
  config.topologySyncInterval >= 15 && config.topologySyncInterval <= 86400
  ? config.topologySyncInterval : 300;

class SyncInputError extends Error {}

async function readSource(root, source) {
  const directory = join(root, source.key);
  const entries = await lstat(directory).then(info => {
    if (!info.isDirectory()) throw new SyncInputError('The import source must be a directory.');
    return readdir(directory, { withFileTypes: true });
  }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const names = entries.filter(entry => entry.isFile() && source.extension.test(entry.name)).map(entry => entry.name).sort();
  if (names.length > source.limit) throw new SyncInputError('Use up to ' + source.limit + ' files per import.');
  const hash = createHash('sha256').update(JSON.stringify([root, source.key]));
  const files = [];
  let total = 0;
  for (const name of names) {
    const handle = await open(join(directory, name),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new SyncInputError('Use regular export files.');
      total += info.size;
      if (total > byteLimit) throw new SyncInputError('Use up to 8 MiB per import.');
      const buffer = Buffer.alloc(info.size + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== info.size || (await handle.stat()).mtimeMs !== info.mtimeMs) {
        throw new SyncInputError('An export changed during import. Publish files by renaming completed exports into place.');
      }
      const content = buffer.subarray(0, bytesRead).toString('utf8');
      files.push({ name, content });
      hash.update(JSON.stringify([name, content]));
    } finally {
      await handle.close();
    }
  }
  return { files, hash: hash.digest('hex') };
}

function readState(source) {
  return getDatabase().prepare('SELECT * FROM topology_sync_state WHERE source = ?').get(source) || {
    source, input_hash: null, live_revision: null, baseline_id: null, snapshot_id: null,
    imported_at: null, details: null
  };
}

function saveState(row) {
  getDatabase().prepare(`
    INSERT INTO topology_sync_state
      (source, status, input_hash, live_revision, baseline_id, snapshot_id, checked_at, imported_at, details, error)
    VALUES (@source, @status, @input_hash, @live_revision, @baseline_id, @snapshot_id, @checked_at, @imported_at, @details, @error)
    ON CONFLICT(source) DO UPDATE SET status = excluded.status, input_hash = excluded.input_hash,
      live_revision = excluded.live_revision, baseline_id = excluded.baseline_id, snapshot_id = excluded.snapshot_id,
      checked_at = excluded.checked_at, imported_at = excluded.imported_at, details = excluded.details, error = excluded.error
  `).run(row);
}

function comparisonCounts(base, graph) {
  if (!base) return null;
  const diff = compareGraphs(base.graph, graph);
  return {
    components: diff.addedNodes.length + diff.removedNodes.length + diff.changedNodes.length,
    addedRelationships: diff.addedEdges.length,
    removedRelationships: diff.removedEdges.length,
    policyChanges: diff.changedPolicies.length,
    evidenceChanges: diff.changedEvidence.length
  };
}

function stageImport(source, { files, hash }, checkedAt) {
  getDatabase().transaction(() => {
    const previous = readState(source.key);
    if (!files.length) {
      saveState({ ...previous, status: 'waiting', checked_at: checkedAt, error: null });
      return;
    }
    const telemetry = source.key === 'telemetry';
    const live = telemetry ? versions.read('live') : null;
    const liveRevision = live?.revision ?? null;
    if (previous.input_hash === hash && previous.live_revision === liveRevision) {
      saveState({ ...previous, status: 'current', checked_at: checkedAt, error: null });
      return;
    }

    const result = telemetry ? importTelemetry(files, live.graph) : importKubernetes(files);
    const last = previous.snapshot_id ? versions.read(previous.snapshot_id) : null;
    const sameSnapshot = last?.revision === revision(result.graph);
    const label = source.name + ' sync ' + checkedAt;
    const baseline = telemetry
      ? (previous.baseline_id && previous.live_revision === liveRevision
        ? versions.read(previous.baseline_id) : versions.save(label + ' baseline', 'snapshot', live.graph))
      : sameSnapshot ? (previous.baseline_id && versions.read(previous.baseline_id)) : last;
    const snapshot = sameSnapshot ? last : versions.save(label, 'snapshot', result.graph, baseline?.id);
    const observedAt = (result.sample || []).reduce((latest, edge) => {
      const timestamp = edge.observed.lastSeen;
      return timestamp && (!latest || timestamp > latest) ? timestamp : latest;
    }, null);
    saveState({
      source: source.key, status: 'current', input_hash: hash, live_revision: liveRevision,
      baseline_id: baseline?.id ?? null, snapshot_id: snapshot.id, checked_at: checkedAt, imported_at: checkedAt,
      details: JSON.stringify({
        files: files.length, observedAt, counts: comparisonCounts(baseline, result.graph),
        observedOnly: result.summary.observedOnly, declaredWithoutMatch: result.summary.declaredWithoutMatch
      }),
      error: null
    });
  })();
}

async function runTopologySync(directory) {
  const root = resolve(directory);
  for (const source of sources) {
    const checkedAt = new Date().toISOString();
    try {
      stageImport(source, await readSource(root, source), checkedAt);
    } catch (error) {
      const message = error instanceof SyncInputError ? error.message : error.status === 400
        ? 'The export could not be imported. Check its format and completeness.'
        : 'The import could not be completed. Check the server’s export directory and storage.';
      saveState({ ...readState(source.key), status: 'error', checked_at: checkedAt, error: message });
    }
  }
}

function topologySyncStatus() {
  return {
    enabled: Boolean(config.topologySyncDir), intervalSeconds,
    sources: sources.map(source => {
      const state = readState(source.key);
      return {
        id: source.key, label: source.name, status: state.status || 'waiting',
        checkedAt: state.checked_at ?? null, importedAt: state.imported_at,
        baselineId: state.baseline_id, snapshotId: state.snapshot_id,
        details: state.details ? JSON.parse(state.details) : null, error: state.error ?? null
      };
    })
  };
}

function startTopologySync(directory = config.topologySyncDir) {
  let stopped = false;
  let timer;
  let running;
  const poll = () => {
    running = runTopologySync(directory).catch(() => {
      console.error('Scheduled topology import could not save its status.');
    }).finally(() => {
      if (!stopped) timer = setTimeout(poll, intervalSeconds * 1000).unref();
    });
  };
  if (directory) poll();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

module.exports = { runTopologySync, topologySyncStatus, startTopologySync };
