const request = require('supertest');
const app = require('../src/app');
const { DependencyGraph } = require('../src/graph/graph');
const { simulateTopologyFailure } = require('../src/graph/failureModel');
const { importKubernetes } = require('../src/reviews/kubernetes');
const { describeGraph } = require('../src/services/ai/describeGraph');
const hf = require('../src/services/ai/ai.hf.service');

test('fallbacks protect consumers until the whole group fails, while optional loss degrades', () => {
  const graph = new DependencyGraph();
  ['primary','replica','cache','checkout','portal'].forEach(id => graph.addComponent({ id }));
  for (const source of ['primary', 'replica']) graph.addEdge({ source, target: 'checkout', requirement: 'fallback', fallbackGroup: 'db' });
  graph.addEdge({ source: 'cache', target: 'checkout', requirement: 'optional' });
  graph.addEdge({ source: 'checkout', target: 'portal' });
  const partial = simulateTopologyFailure(graph, ['primary', 'cache']);
  expect([...partial.unavailable.keys()]).toEqual(['primary', 'cache']);
  expect(partial.degraded.has('checkout')).toBe(true);
  expect(partial.protectedByFallback[0]).toMatchObject({ target: 'checkout', available: ['replica'] });
  const full = simulateTopologyFailure(graph, ['primary', 'replica']);
  expect([...full.unavailable.keys()]).toEqual(['primary', 'replica', 'checkout', 'portal']);
  expect(full.unavailable.get('checkout')).toMatchObject({ group: 'db', providers: ['primary', 'replica'] });
});

test('a dependency policy change updates the review without changing graph reachability', () => {
  const { editDraft, importManifests } = require('../src/reviews/topology');
  const { compareGraphs } = require('../src/reviews/compare');
  const base = importManifests([{ name: 'shop.yaml', content: 'service: Shop\ntype: APPLICATION\ndependencies: [Primary DB, Replica DB]' }]);
  const proposed = ['primary-db', 'replica-db'].reduce((graph, source) => editDraft(graph, {
    operation: 'editRelationship', source, target: 'shop', requirement: 'fallback', fallbackGroup: 'storage'
  }), base);
  const diff = compareGraphs(base, proposed);
  expect(diff.changedPolicies).toHaveLength(2);
  expect(diff.addedEdges).toHaveLength(0);
  expect(diff.blastRadiusChanges.find(change => change.node.id === 'primary-db')).toMatchObject({ before: 1, after: 0 });
});

test('Kubernetes keeps namespaces and maps selectors, references and ingress without retaining secrets', () => {
  const files = [{ name: 'cluster.yaml', content: `
kind: Service
metadata: {name: checkout, namespace: shop}
spec: {selector: {app: checkout}}
---
kind: Deployment
metadata: {name: checkout, namespace: shop}
spec:
  template:
    metadata: {labels: {app: checkout}}
    spec:
      containers:
        - name: app
          envFrom:
            - secretRef: {name: private, optional: true}
---
kind: Deployment
metadata: {name: checkout, namespace: staging}
spec:
  template:
    metadata: {labels: {app: checkout}}
---
kind: Secret
metadata: {name: private, namespace: shop}
data: {secret: 'discarded-value'}
---
kind: Ingress
metadata: {name: public, namespace: shop}
spec:
  defaultBackend: {service: {name: checkout}}
` }];
  const { graph, summary } = importKubernetes(files);
  expect(summary.unmatchedServices).toBe(0);
  expect(graph.edges).toHaveLength(3);
  const target = graph.nodes.find(node => node.metadata.kubernetes.kind === 'Service');
  const edge = graph.edges.find(link => link.target === target.id);
  expect(graph.nodes.find(node => node.id === edge.source).metadata.kubernetes.namespace).toBe('shop');
  expect(graph.edges.some(link => link.requirement === 'optional')).toBe(true);
  expect(JSON.stringify(graph)).not.toContain('discarded-value');
});

test('Copilot previews a full topology and saves an isolated review draft', async () => {
  const api = request(app);
  const description = 'Shop is an application. Shop calls Checkout API. Checkout API uses Primary DB or Replica DB. Checkout API optionally uses Cache.';
  const preview = (await api.post('/api/ai/graph/preview').send({ description }).expect(200)).body.data;
  expect(preview.graph.nodes).toHaveLength(5);
  expect(preview.graph.edges.filter(edge => edge.requirement === 'fallback')).toHaveLength(2);
  const draft = (await api.post('/api/ai/graph/draft').send({ name: 'Shop', id: preview.id }).expect(200)).body.data;
  await api.post('/api/ai/graph/draft').send({ name: 'Shop', id: preview.id }).expect(404);
  const comparison = (await api.get('/api/reviews/compare').query({ base: draft.baseId, proposed: draft.id })).body.data;
  expect(comparison.proposed.graph.nodes.some(node => node.id === 'shop')).toBe(true);
  const live = (await api.get('/api/reviews/versions/live')).body.data;
  expect(live.graph.nodes.some(node => node.id === 'shop')).toBe(false);
  await api.post('/api/reviews/apply/' + draft.id).send({ liveRevision: live.revision, versionRevision: draft.revision }).expect(200);
  const failure = (await api.post('/api/impact/failure').send({ componentIds: ['primary-db', 'replica-db'] }).expect(200)).body.data;
  expect(failure.allImpacted.map(entry => entry.component.id)).toEqual(['checkout-api', 'shop']);
});

test('invalid model output falls back to explicit local extraction', async () => {
  const configured = hf.token;
  hf.token = 'configured-for-test';
  const mock = jest.spyOn(hf, 'chatCompletion').mockResolvedValue({ success: true, text: '{"components":[]}' });
  try {
    const result = await describeGraph('Storefront calls Catalog API.');
    expect(result.extraction).toBe('local');
    expect(result.graph.edges[0]).toMatchObject({ source: 'catalog-api', target: 'storefront' });
  } finally {
    hf.token = configured;
    mock.mockRestore();
  }
});
