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
