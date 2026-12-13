const { createHmac } = require('node:crypto');
const request = require('supertest');

const repository = 'example/topology';
const secret = 'workspace-github-test-key';
const setupKey = 'workspace-test-github';
process.env.WORKSPACE_PASSWORD = setupKey;
process.env.GITHUB_REVIEW_REPOSITORY = repository;
process.env.GITHUB_REVIEW_WEBHOOK_SECRET = secret;
process.env.GITHUB_REVIEW_TOKEN = '';

const app = require('../src/app');
const { getDatabase } = require('../src/database/sqlite');
const { processNextGitHubReview } = require('../src/reviews/githubReview');
const baseSha = 'b'.repeat(40);
const headSha = 'a'.repeat(40);
const sha = value => ({ sha: value });
const api = request(app);
const receive = '/api/integrations/github';
const rows = () => getDatabase().prepare('SELECT * FROM github_review_deliveries ORDER BY pull_number').all();
const event = (number, pull = {}) => ({
  action: 'opened', number, repository: { full_name: repository },
  pull_request: { draft: false, base: sha(baseSha), head: sha(headSha), ...pull }
});

function deliver(payload, { key = secret, event = 'pull_request' } = {}) {
  const body = JSON.stringify(payload);
  return api.post(receive)
    .set('Content-Type', 'application/json')
    .set('X-GitHub-Event', event)
    .set('X-Hub-Signature-256', 'sha256=' + createHmac('sha256', key).update(body).digest('hex'))
    .send(body);
}

async function createFollower(admin, username, teams) {
  const reader = request.agent(app);
  const invite = (await admin.post('/api/account/users').send({ username, role: 'viewer' }).expect(200)).body.data;
  await reader.post('/api/account/activate').send({ code: invite.code, password: 'private-profile-password' }).expect(200);
  for (const team of teams) await reader.post('/api/account/subscriptions').send({ team }).expect(200);
  return reader;
}

const pullResponse = (overrides = {}) => ({
  title: 'Order endpoint update',
  state: 'open', draft: false, changed_files: 2, base: sha(baseSha), head: sha(headSha), ...overrides
});

afterEach(() => jest.restoreAllMocks());

test('checks signature and repository before queuing and ignores draft pull requests', async () => {
  await deliver(event(72), { key: 'wrong-signing-key' }).expect(401);
  await deliver({ ...event(72), repository: { full_name: 'elsewhere/topology' } }).expect(403);
  await deliver(event(72, { draft: true })).expect(204);
  await deliver(event(72, { head: sha('bad-value') })).expect(400);
  await deliver(event(72), { event: 'ping' }).expect(204);
  expect(rows()).toEqual([]);
});

test('maps updated paths to affected owners, deduplicates deliveries and preserves the live graph', async () => {
  const admin = request.agent(app);
  await admin.post('/api/account/bootstrap').send({ setupKey, username: 'github-admin', password: 'private-admin-password' }).expect(200);
  const follower = await createFollower(admin, 'github-follower', ['commerce', 'fulfillment', 'procurement']);
  const observer = await createFollower(admin, 'github-observer', ['other']);
  const liveBefore = (await admin.get('/api/reviews/versions/live').expect(200)).body.data;
  const snapshot = (await admin.post('/api/reviews/imports').send({ name: 'Owned services', files: [
    { name: 'orders.yaml', content: 'service: Order API\nowner: Commerce' },
    { name: 'checkout.yaml', content: 'service: Checkout\ntype: APPLICATION\nowner: Fulfillment\ndependencies: [Order API]' },
    { name: 'suppliers.yaml', content: 'service: Supplier API\nowner: Procurement' },
    { name: 'other.yaml', content: 'service: Unrelated Service\nowner: Other' }
  ] }).expect(200)).body.data;
  await admin.post('/api/reviews/apply/' + snapshot.id)
    .send({ liveRevision: liveBefore.revision, versionRevision: snapshot.revision }).expect(200);
  const countBefore = (await follower.get('/api/account/notifications').expect(200)).body.data.unread;
  const stub = jest.spyOn(global, 'fetch').mockImplementation(async url => {
    if (url.endsWith('/pulls/73')) return Response.json(pullResponse());
    if (url.includes('/files?')) return Response.json([
      { filename: 'specs/orders.yaml' },
      { filename: 'backend/data/suppliers-new.yaml', previous_filename: 'backend/data/suppliers.yaml' }
    ]);
    expect(url).toBe('https://api.github.com/repos/example/topology/contents/.github/dependency-review.json?ref=' + baseSha);
    return Response.json({ type: 'file', encoding: 'base64', content: Buffer.from(
      JSON.stringify({ contracts: { 'order-api': 'specs/orders.yaml' } })
    ).toString('base64') });
  });

  await deliver(event(73)).expect(202);
  await deliver(event(73)).expect(202);
  expect(rows()).toHaveLength(1);
  expect(await processNextGitHubReview()).toBe(true);
  expect(await processNextGitHubReview()).toBe(false);
  expect(stub).toHaveBeenCalledTimes(4);
  await deliver(event(73)).expect(202);
  expect(await processNextGitHubReview()).toBe(false);
  const inbox = (await follower.get('/api/account/notifications').expect(200)).body.data;
  expect(inbox.unread).toBe(countBefore + 1);
  expect(inbox.items[0]).toMatchObject({
    kind: 'pull-request', title: 'PR #73 · Order endpoint update',
    pullRequestUrl: 'https://github.com/example/topology/pull/73', base: null, proposed: null
  });
  expect(inbox.items[0].teams.sort()).toEqual(['Commerce', 'Fulfillment', 'Procurement']);
  expect((await observer.get('/api/account/notifications').expect(200)).body.data.items
    .some(item => item.kind === 'pull-request')).toBe(false);
  expect((await admin.get('/api/reviews/versions/live').expect(200)).body.data.revision).toBe(snapshot.revision);
});

test('retries temporary failures and skips deliveries superseded by a newer head', async () => {
  await deliver(event(74)).expect(202);
  const stub = jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response(null, { status: 502 }));
  const now = Date.now();
  expect(await processNextGitHubReview(now)).toBe(true);
  const pending = rows().find(row => row.pull_number === 74);
  expect(pending).toMatchObject({ status: 'pending', attempts: 1, next_attempt_at: now + 15000 });
  expect(await processNextGitHubReview(now)).toBe(false);
  stub.mockResolvedValueOnce(Response.json(pullResponse({ head: sha('c'.repeat(40)) })));
  expect(await processNextGitHubReview(now + 15000)).toBe(true);
  expect(rows().find(row => row.pull_number === 74).status).toBe('complete');
  expect(stub).toHaveBeenCalledTimes(2);
});

test('redelivery requeues a terminal failure without restarting completed deliveries', async () => {
  await deliver(event(75)).expect(202);
  getDatabase().prepare('UPDATE github_review_deliveries SET attempts = 4 WHERE pull_number = 75').run();
  jest.spyOn(global, 'fetch').mockResolvedValueOnce(new Response(null, { status: 404 }));
  const log = jest.spyOn(console, 'error').mockImplementation(() => {});
  await processNextGitHubReview();
  expect(rows().find(row => row.pull_number === 75)).toMatchObject({ status: 'failed', attempts: 5 });
  expect(log).toHaveBeenCalledTimes(1);
  await deliver(event(75)).expect(202);
  expect(rows().find(row => row.pull_number === 75)).toMatchObject({ status: 'pending', attempts: 0 });
});
