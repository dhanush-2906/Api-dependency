const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join, resolve } = require('node:path');

const script = resolve(__dirname, '../scripts/review-pr.js');
const mapping = { contracts: { 'order-api': 'specs/orders.json' }, traces: ['evidence/sample.json'] };
const configFile = '.github/dependency-review.json';
const contractFile = 'specs/orders.json';
const order = 'service: Order API\nowner: Orders\n';
const checkout = 'service: Checkout UI\ntype: APPLICATION\nowner: Checkout\ntests: checkout-orders\ndependencies: [Order API]\n';
const specification = paths => ({ openapi: '3.0.3', paths });
const operation = { '/orders/{id}': { get: { responses: { 200: { description: 'OK' } } } } };
const attribute = (key, stringValue) => ({ key, value: { stringValue } });
const resource = (name, span) => ({
  resource: { attributes: [attribute('service.name', name)] },
  scopeSpans: [{ spans: [{ traceId: 'a'.repeat(32), ...span }] }]
});
const evidence = { resourceSpans: [
  resource('Reporting Worker', { spanId: '1'.repeat(16), kind: 3 }),
  resource('Order API', { spanId: '2'.repeat(16), parentSpanId: '1'.repeat(16), kind: 2,
    attributes: [attribute('http.request.method', 'GET'), attribute('http.route', '/orders/{id}')] })
] };

let repo;
let baseline;

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
function put(path, value) {
  const filename = join(repo, path);
  mkdirSync(dirname(filename), { recursive: true });
  writeFileSync(filename, typeof value === 'string' ? value : JSON.stringify(value));
}
function commit(message) {
  git('add', '.');
  git('-c', 'user.email=review@example.invalid', '-c', 'user.name=PR Review Test',
    '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}
const review = (...flags) => spawnSync(process.execPath, [script, baseline, 'HEAD', ...flags],
  { cwd: repo, encoding: 'utf8' });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'dependency-pr-review-'));
  git('init', '-q');
  put(configFile, mapping);
  put('backend/data/order.yaml', order);
  put('backend/data/checkout.yaml', checkout);
  put(contractFile, specification(operation));
  put(mapping.traces[0], evidence);
  baseline = commit('Baseline');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

test('combines topology and OpenAPI findings, separates trace callers and supports opt-in failure', () => {
  put('backend/data/checkout.yaml', checkout.replace('[Order API]', '[Order API, Search API]'));
  put(contractFile, specification({}));
  put(mapping.traces[0], { resourceSpans: [] });
  commit('Change topology and remove the Order endpoint');

  const advisory = review();
  expect(advisory.stderr).toBe('');
  expect(advisory.status).toBe(0);
  expect(advisory.stdout).toContain('**Breaking contract findings** 1');
  expect(advisory.stdout).toContain('Operation removed');
  expect(advisory.stdout).toContain('Observed callers: Reporting Worker (1)');
  expect(advisory.stdout).toContain('Topology review candidates: Checkout UI\n');
  expect(advisory.stdout).toContain('Owner Checkout · Test suite checkout-orders');
  expect(advisory.stdout).toContain('Verify consumers have migrated to a supported endpoint.');
  expect(advisory.stdout).toContain('Added relationship: Search API → Checkout UI');

  const gated = review('--fail-on-breaking');
  expect(gated.status).toBe(1);
  expect(gated.stdout).toBe(advisory.stdout);
});

test('reviews a spec removed with its mapping, and accepts a mapped file move without API changes', () => {
  const moved = 'specs/renamed orders.json';
  rmSync(join(repo, contractFile));
  put(moved, specification(operation));
  put(configFile, { ...mapping, contracts: { 'order-api': moved } });
  commit('Move the contract');
  expect(review('--fail-on-breaking')).toMatchObject({
    status: 0, stdout: expect.stringContaining('**Breaking contract findings** 0')
  });

  rmSync(join(repo, moved));
  put(configFile, {});
  commit('Remove the contract and mapping');
  expect(review('--fail-on-breaking')).toMatchObject({
    status: 1, stdout: expect.stringContaining('Contract absent in the proposed revision')
  });
});

test('reports invalid inputs distinctly from breaking findings and skips unrelated changes', () => {
  put('notes.md', 'Documentation update.');
  commit('Edit documentation');
  expect(review('--fail-on-breaking')).toMatchObject({
    status: 0, stdout: expect.stringContaining('**OpenAPI contracts reviewed** 0')
  });

  put(contractFile, { openapi: '2.0', paths: {} });
  commit('Supply an unsupported contract');
  expect(review('--fail-on-breaking')).toMatchObject({
    status: 2, stderr: expect.stringContaining('must be an OpenAPI 3.0 or 3.1')
  });
});
