const request = require('supertest');
const app = require('../src/app');
const dataset = require('../src/services/dataset.service');
const { closeDatabase } = require('../src/database/sqlite');

const api = request(app);
const path = '/api/reviews';
const span = (id, kind, parentSpanId, traceId = 'a'.repeat(32)) => ({
  traceId, spanId: id.toString(16).padStart(16, '0'), kind,
  parentSpanId: parentSpanId?.toString(16).padStart(16, '0'),
  startTimeUnixNano: '1760000000000000000', endTimeUnixNano: '1760000000010000000'
});
const attribute = (key, value) => ({ key, value: { stringValue: value } });
const resource = (name, spans) => ({
  resource: { attributes: [attribute('service.name', name)] },
  scopeSpans: [{ spans }]
});
const endpoint = [attribute('http.request.method', 'GET'), attribute('http.route', '/items')];
const client = span(1, 'SPAN_KIND_CLIENT');
const server = { ...span(2, 2, 1), attributes: endpoint };
const files = [{ name: 'sample.json', content: JSON.stringify({ resourceSpans: [
  resource('Admin Console', [client, client]),
  resource('Payment Gateway', [server, { ...span(3, 2, 1, 'b'.repeat(32)), attributes: endpoint }]),
  resource('Auth Service', [{ ...span(4, 2, 1), attributes: endpoint }])
] }) }];
const live = async () => (await api.get(path + '/versions/live')).body.data;

test('imports matched OTLP pairs with direction, provenance, timing and deduplication', async () => {
  const original = await live();
  const preview = (await api.post(path + '/telemetry').send({ files }).expect(200)).body.data;
  expect(preview.summary).toMatchObject({
    received: 5, newComponents: 0, observedOnly: 1, corroborated: 1, skipped: { unmatched: 1, duplicates: 1 }
  });
  const observation = preview.sample.find(edge => edge.source === 'payment-gateway');
  expect(observation).toMatchObject({ target: 'admin-console', observedOnly: true, observed: {
    count: 1, lastSeen: '2025-10-09T08:53:20.010Z', averageServerMs: 10,
    endpoints: [{ method: 'GET', path: '/items', count: 1 }]
  } });
  expect(preview.sample.find(edge => edge.source === 'auth-service').observedOnly).toBe(false);
  expect((await live()).revision).toBe(original.revision);
  await api.post(path + '/telemetry').send({ files, name: 'Sample', revision: 'old' }).expect(409);
  const snapshot = (await api.post(path + '/telemetry').send({ files, name: 'Sample', revision: preview.revision }).expect(200)).body.data;
  const compared = (await api.get(path + '/compare').query({ base: 'live', proposed: snapshot.id })).body.data;
  expect(compared.diff.changedEvidence[0]).toMatchObject({ source: 'auth-service', target: 'admin-console' });

  const baseline = { name: 'old.json', content: JSON.stringify({ openapi: '3.0.0', paths: { '/items': { get: {} } } }) };
  const proposed = { name: 'new.json', content: JSON.stringify({ openapi: '3.0.0', paths: {} }) };
  const contract = (await api.post(path + '/contracts').send({ baseline, proposed,
    providerId: 'payment-gateway', topologyId: snapshot.id }).expect(200)).body.data;
  expect(contract.usage.operations[0].observed).toEqual([expect.objectContaining({ id: 'admin-console', count: 1 })]);

  await api.post(path + '/apply/' + snapshot.id).send({ liveRevision: preview.revision, versionRevision: snapshot.revision }).expect(200);
  closeDatabase();
  dataset.initialize();
  const reapplied = await live();
  expect(reapplied.revision).toBe(snapshot.revision);
  expect(reapplied.graph.edges.find(edge => edge.source === 'payment-gateway' && edge.target === 'admin-console').observed).toEqual(observation.observed);
});

test('an incomplete trace never implies an edge from a span name or URL', async () => {
  const unmatched = [{ name: 'orphan.json', content: JSON.stringify({ resourceSpans: [
    resource('Admin Console', [{ ...client, name: 'Payment Gateway', attributes: [attribute('url.full', 'https://gateway.example/items')] }])
  ] }) }];
  await api.post(path + '/telemetry').send({ files: unmatched }).expect(400);
});

test('incident investigation ranks a provider that reaches both affected applications', async () => {
  const result = (await api.post(path + '/investigate').send({
    targets: ['admin-console', 'customer-portal']
  }).expect(200)).body.data;
  expect(result.candidates[0]).toMatchObject({ id: 'auth-service', reachableTargets: 2 });
  expect(result.candidates[0].routes.map(route => route.target)).toEqual(['Admin Console', 'Customer Portal']);
});
