const fs = require('node:fs');
const path = require('node:path');
const request = require('supertest');
const app = require('../src/app');
const hf = require('../src/services/ai/ai.hf.service');
const { expected, checkCheckoutGraph } = require('./fixtures/checkCheckoutGraph');

const quotes = [
  'Customer Portal is a web application that sends requests to Checkout API',
  'Checkout API calls Auth Service before accepting an order',
  'Checkout API writes to Orders Primary DB with Orders Replica DB as a fallback',
  'Checkout API writes to Orders Primary DB with Orders Replica DB as a fallback',
  'Checkout API optionally uses Redis Cache',
  'Checkout API calls Payment Gateway to authorize payments',
  'Notification Worker depends on Checkout API and calls Email Provider',
  'Notification Worker depends on Checkout API and calls Email Provider',
  'Reporting API reads from Orders Replica DB'
];

function modelOutput() {
  const names = {
    'customer-portal': 'Customer Portal',
    'checkout-api': 'Checkout API',
    'auth-service': 'Auth Service',
    'orders-primary-db': 'Orders Primary DB',
    'orders-replica-db': 'Orders Replica DB',
    'redis-cache': 'Redis Cache',
    'payment-gateway': 'Payment Gateway',
    'notification-worker': 'Notification Worker',
    'email-provider': 'Email Provider',
    'reporting-api': 'Reporting API'
  };
  return {
    components: Object.entries(expected.components).map(([id, type]) => ({ name: names[id], type })),
    relationships: expected.relationships.map(([source, target, requirement], index) => ({
      provider: names[source], consumer: names[target], requirement,
      fallbackGroup: requirement === 'fallback' ? 'orders-db' : null,
      evidence: quotes[index]
    }))
  };
}

async function preview() {
  const response = await request(app).post('/api/ai/graph/preview').send({ description: expected.description }).expect(200);
  return response.body.data;
}

async function withMockProvider(reply, action) {
  const original = hf.token;
  hf.token = 'test-only-placeholder';
  const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async () => reply());
  try {
    return await action(fetchMock);
  } finally {
    fetchMock.mockRestore();
    hf.token = original;
  }
}

const completion = output => new Response(JSON.stringify({
  choices: [{ message: { content: JSON.stringify(output) } }]
}));

test('local extraction covers the realistic checkout graph exactly', async () => {
  const result = await preview();
  expect(result.extraction).toBe('local');
  checkCheckoutGraph(result.graph);
});

test('the provider response yields an evidenced draft and leaves the live topology unchanged', async () => {
  await withMockProvider(() => completion(modelOutput()), async fetchMock => {
    const api = request(app);
    const before = (await api.get('/api/reviews/versions/live')).body.data.revision;
    const result = await preview();
    expect(result.extraction).toBe('model');
    expect(result.evidence).toHaveLength(9);
    checkCheckoutGraph(result.graph);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(hf.routerUrl);
    expect(options.headers.Authorization).toBe('Bearer test-only-placeholder');
    expect(JSON.parse(options.body).messages.at(-1).content).toBe(expected.description);
    const draft = (await api.post('/api/ai/graph/draft').send({ id: result.id, name: 'Checkout release' }).expect(200)).body.data;
    checkCheckoutGraph(draft.graph);
    expect(JSON.stringify(draft.graph)).not.toContain(quotes[0]);
    expect((await api.get('/api/reviews/versions/live')).body.data.revision).toBe(before);
  });
});

test.each([
  ['an invented component', output => output.components.push({ name: 'Metrics Collector', type: 'SERVICE' })],
  ['a reversed dependency', output => Object.assign(output.relationships[0], { provider: 'Customer Portal', consumer: 'Checkout API' })],
  ['an omitted dependency', output => output.relationships.pop()],
  ['a changed dependency policy', output => { output.relationships[4].requirement = 'required'; }],
  ['a negated relationship', output => output.relationships.push({
    provider: 'Payment Gateway', consumer: 'Reporting API', requirement: 'required',
    evidence: 'Reporting API never calls Payment Gateway'
  })]
])('rejects model output with %s and validates the local alternative', async (_, mutate) => {
  const output = modelOutput();
  mutate(output);
  await withMockProvider(() => completion(output), async () => {
    const result = await preview();
    expect(result.extraction).toBe('local');
    expect(result.modelIssue).toMatch(/could not be verified/);
    checkCheckoutGraph(result.graph);
  });
});

test('reports authenticated provider failures without relaying provider body text', async () => {
  await withMockProvider(() => new Response('Diagnostic response body', { status: 401 }), async () => {
    const result = await preview();
    expect(result.extraction).toBe('local');
    expect(result.modelIssue).toBe('Hugging Face API returned HTTP 401.');
    expect(JSON.stringify(result)).not.toContain('Diagnostic response body');
    checkCheckoutGraph(result.graph);
  });
});

test('a 100-component description previews and saves without changing live topology', async () => {
  const description = fs.readFileSync(path.join(__dirname, '../../frontend/src/components/Copilot/examples/commerce-100.txt'), 'utf8');
  const api = request(app);
  const before = (await api.get('/api/reviews/versions/live').expect(200)).body.data.revision;
  const result = (await api.post('/api/ai/graph/preview').send({ description }).expect(200)).body.data;
  expect(result.extraction).toBe('local');
  expect(result.graph.nodes).toHaveLength(100);
  expect(result.graph.edges).toHaveLength(117);
  expect(result.questions).toEqual([]);
  const domains = ['catalog', 'search', 'cart', 'checkout', 'order', 'inventory', 'payments', 'shipping', 'support'];
  for (const domain of domains) {
    const dependencies = result.graph.edges.filter(edge => edge.target === domain + '-service');
    expect(dependencies.find(edge => edge.source === domain + '-cache')?.requirement).toBe('optional');
    const fallbacks = dependencies.filter(edge => edge.requirement === 'fallback');
    expect(fallbacks.map(edge => edge.source).sort()).toEqual([domain + '-primary-db', domain + '-replica-db']);
    expect(fallbacks[0].fallbackGroup).toBe(fallbacks[1].fallbackGroup);
  }
  expect(result.graph.edges).toContainEqual(expect.objectContaining({ source: 'catalog-api', target: 'api-gateway' }));
  expect(result.graph.edges).toContainEqual(expect.objectContaining({ source: 'api-gateway', target: 'storefront-portal' }));

  const saved = (await api.post('/api/ai/graph/draft').send({ id: result.id, name: 'Commerce capacity check' }).expect(200)).body.data;
  const comparison = (await api.get('/api/reviews/compare').query({ base: saved.baseId, proposed: saved.id }).expect(200)).body.data;
  expect(comparison.proposed.graph).toEqual(result.graph);
  expect((await api.get('/api/reviews/versions/live')).body.data.revision).toBe(before);
});

test('a 2,500-node description can be reviewed, applied and inspected within the automatic analysis budget', async () => {
  const api = request(app);
  const original = (await api.get('/api/reviews/versions/live').expect(200)).body.data;
  const description = [
    'Operations Portal calls Service 2499.',
    ...Array.from({ length: 2498 }, (_, i) => `Service ${i + 2} depends on Service ${i + 1}.`)
  ].join('\n');
  const preview = (await api.post('/api/ai/graph/preview').send({ description }).expect(200)).body.data;
  expect(preview.graph.nodes).toHaveLength(2500);
  expect(preview.graph.edges).toHaveLength(2499);
  const draft = (await api.post('/api/ai/graph/draft').send({ id: preview.id, name: 'Large topology check' }).expect(200)).body.data;
  const comparison = (await api.get('/api/reviews/compare').query({ base: draft.baseId, proposed: draft.id }).expect(200)).body.data;
  expect(comparison.proposed.graph.nodes).toHaveLength(2500);
  expect(comparison.diff.introducedCycles).toEqual([]);
  expect(comparison.diff.analysisWarnings).toContain('Automatic all-component blast radius ranking exceeded the analysis budget.');
  expect(comparison.diff.newlyExposed[0].findingCount).toBe(2499);
  expect((await api.get('/api/reviews/versions/live').expect(200)).body.data.revision).toBe(original.revision);

  await api.post('/api/reviews/apply/' + draft.id).send({ liveRevision: original.revision, versionRevision: draft.revision }).expect(200);
  const metrics = (await api.get('/api/metrics').expect(200)).body.data;
  expect(metrics).toMatchObject({ totalComponents: 2500, totalDependencies: 2499, blastRadiusRanked: false });
  const outage = (await api.get('/api/impact/failure/service-1').expect(200)).body.data;
  expect(outage.metrics.totalAffected).toBe(2499);
  expect(outage.impactPaths.length).toBeGreaterThan(0);
  expect(outage.impactPaths.length).toBeLessThan(outage.metrics.totalAffected);
});
