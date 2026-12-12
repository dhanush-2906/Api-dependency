const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const request = require('supertest');
const app = require('../src/app');
const { closeDatabase } = require('../src/database/sqlite');
const { runTopologySync, startTopologySync } = require('../src/reviews/sync');

const api = request(app);
const check = async () => (await api.get('/api/reviews/sync').expect(200)).body.data;
const live = async () => (await api.get('/api/reviews/versions/live').expect(200)).body.data;
const attribute = (key, stringValue) => ({ key, value: { stringValue } });
const resource = (name, span) => ({
  resource: { attributes: [attribute('service.name', name)] },
  scopeSpans: [{ spans: [{ traceId: 'a'.repeat(32), ...span }] }]
});
const service = (dependsOn = '') => [
  'apiVersion: v1', 'kind: Service', 'metadata:', '  name: checkout', '  namespace: shop',
  ...(dependsOn ? ['  annotations:', '    dependency-intelligence.io/depends-on: ' + dependsOn] : [])
].join('\n');
let directory;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'topology-sync-'));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function put(source, filename, content) {
  const folder = join(directory, source);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, filename), content);
}

test('stages Kubernetes drift against the last export and keeps the latest successful snapshot after errors', async () => {
  const original = await live();
  put('kubernetes', 'service.yaml', service());
  const stop = startTopologySync(directory);
  await stop();
  const first = (await check()).sources.find(source => source.id === 'kubernetes');
  expect(first).toMatchObject({ status: 'current', baselineId: null, details: { files: 1, counts: null } });
  expect(first.snapshotId).toBeTruthy();

  put('kubernetes', 'service.yaml', service() + '\n# Refresh with equivalent data\n');
  await runTopologySync(directory);
  expect((await check()).sources[0]).toMatchObject({ snapshotId: first.snapshotId, baselineId: null });

  put('kubernetes', 'service.yaml', service('orders'));
  await runTopologySync(directory);
  const drift = (await check()).sources[0];
  expect(drift).toMatchObject({
    baselineId: first.snapshotId, status: 'current',
    details: { counts: { components: 1, addedRelationships: 1, removedRelationships: 0 } }
  });
  expect(drift.snapshotId).not.toBe(first.snapshotId);
  await api.get('/api/reviews/compare').query({ base: drift.baselineId, proposed: drift.snapshotId }).expect(200);

  closeDatabase();
  await runTopologySync(directory);
  expect((await check()).sources[0]).toMatchObject({ snapshotId: drift.snapshotId, importedAt: drift.importedAt });
  put('kubernetes', 'service.yaml', 'metadata: [broken');
  await runTopologySync(directory);
  expect((await check()).sources[0]).toMatchObject({ status: 'error', snapshotId: drift.snapshotId });
  expect((await live()).revision).toBe(original.revision);
});

test('stages telemetry independently and exposes trace freshness without applying the overlay', async () => {
  const original = await live();
  put('kubernetes', 'invalid.yaml', 'metadata: [broken');
  put('telemetry', 'orders.json', JSON.stringify({ resourceSpans: [
    resource('QA Shopper', { spanId: '1'.repeat(16), kind: 3 }),
    resource('QA Provider', {
      spanId: '2'.repeat(16), parentSpanId: '1'.repeat(16), kind: 2, endTimeUnixNano: '1760000000010000000',
      attributes: [attribute('http.request.method', 'GET'), attribute('http.route', '/orders/{id}')]
    })
  ] }));
  await runTopologySync(directory);
  const { sources: [kubernetes, telemetry] } = await check();
  expect(kubernetes.status).toBe('error');
  expect(telemetry).toMatchObject({ status: 'current', details: {
    observedAt: '2025-10-09T08:53:20.010Z', observedOnly: 1, counts: { addedRelationships: 1 }
  } });
  const result = (await api.get('/api/reviews/compare')
    .query({ base: telemetry.baselineId, proposed: telemetry.snapshotId }).expect(200)).body.data;
  expect(result.base.revision).toBe(original.revision);
  expect(result.diff.addedEdges).toEqual([expect.objectContaining({
    source: 'qa-provider', target: 'qa-shopper', observedOnly: true
  })]);
  await runTopologySync(directory);
  expect((await check()).sources[1]).toMatchObject({ snapshotId: telemetry.snapshotId, importedAt: telemetry.importedAt });
  expect((await live()).revision).toBe(original.revision);
});
