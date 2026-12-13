const request = require('supertest');

process.env.WORKSPACE_PASSWORD = 'workspace-test-setup';
const app = require('../src/app');
const { getDatabase } = require('../src/database/sqlite');

const base = '/api/account';
const adminPassword = 'administrator-pass-123';
const memberPassword = 'individual-pass-123';
const setup = agent => agent.post(base + '/bootstrap')
  .send({ setupKey: 'workspace-test-setup', username: 'stef-admin', password: adminPassword });
const invite = (agent, username, role) => agent.post(base + '/users').send({ username, role }).expect(200)
  .then(response => response.body.data);
const activate = (agent, code, password = memberPassword) => agent.post(base + '/activate').send({ code, password }).expect(200);

test('migration, roles, attribution, stale edits and session revocation work through the API', async () => {
  const publicClient = request(app);
  const administrator = request.agent(app);
  const viewer = request.agent(app);
  const editor = request.agent(app);
  await publicClient.get('/api/graph').expect(401);
  await publicClient.get('/api/graph').auth('operator', 'workspace-test-setup').expect(200);
  const admin = await setup(administrator).expect(200);
  expect(admin.headers['set-cookie'][0]).toContain('HttpOnly');
  expect(admin.headers['set-cookie'][0]).toContain('SameSite=Strict');
  expect(admin.body.data.role).toBe('admin');
  await setup(publicClient).expect(409);
  await publicClient.get('/api/graph').auth('operator', 'workspace-test-setup').expect(401);

  const watcher = await invite(administrator, 'auditor', 'viewer');
  await activate(viewer, watcher.code);
  await publicClient.post(base + '/activate').send({ code: watcher.code, password: memberPassword }).expect(400);
  await viewer.get('/api/graph').expect(200);
  await viewer.post('/api/analysis/failure').send({ componentId: 'auth-service' }).expect(200);
  await viewer.post('/api/reviews/imports').send({ files: [{ name: 'test.yaml', content: 'service: A' }] }).expect(200);
  await viewer.post('/api/reviews/imports').send({ name: 'Snapshot', files: [] }).expect(403);
  await viewer.post('/api/components').send({ name: 'Prohibited' }).expect(403);
  await viewer.patch('/api/reviews/drafts/none').send({}).expect(403);
  await viewer.post('/api/ai/execute').send({}).expect(403);
  await viewer.post('/api/ai/graph/preview').send({ description: 'Shop calls Catalog.' }).expect(403);
  await viewer.get(base + '/audit').expect(403);

  const writer = await invite(administrator, 'writer', 'editor');
  await activate(editor, writer.code);
  await editor.post('/api/components/reset').send({}).expect(403);
  await editor.post('/api/components').set('Origin', 'https://different.example').send({ name: 'Prohibited' }).expect(403);
  const original = (await editor.get('/api/components/auth-service')).body.data;
  await editor.post('/api/components').send({ name: 'New tool' }).expect(201);
  await editor.put('/api/components/auth-service').set('X-Topology-Revision', original.revision).send({ type: 'EXTERNAL' }).expect(409);
  const current = (await editor.get('/api/components/auth-service')).body.data;
  await editor.put('/api/components/auth-service').set('X-Topology-Revision', current.revision).send({ type: 'EXTERNAL' }).expect(200);
  const events = (await administrator.get(base + '/audit')).body.data.events;
  expect(events.filter(event => event.action === 'component.edited')).toEqual([
    expect.objectContaining({ actor: writer.account.username, subject: 'auth-service' })
  ]);

  await administrator.patch(base + '/users/' + admin.body.data.id).send({ role: 'viewer', enabled: true }).expect(409);
  await administrator.patch(base + '/users/' + writer.account.id).send({ role: 'viewer', enabled: true }).expect(200);
  await editor.get('/api/graph').expect(200);
  await editor.post('/api/components').send({ name: 'Prohibited' }).expect(403);
  await administrator.patch(base + '/users/' + writer.account.id).send({ role: 'viewer', enabled: false }).expect(200);
  await editor.get('/api/graph').expect(401);
  const account = getDatabase().prepare('SELECT password_hash, setup_hash FROM workspace_users WHERE id = ?').get(writer.account.id);
  expect(account.password_hash).not.toContain(memberPassword);
  expect(account.setup_hash).toBeNull();
});

test('password changes revoke older sessions and expired setup links cannot be used', async () => {
  const admin = request.agent(app);
  const member = request.agent(app);
  const second = request.agent(app);
  await admin.post(base + '/login').send({ username: 'stef-admin', password: adminPassword }).expect(200);
  const invited = await invite(admin, 'teammate', 'editor');
  getDatabase().prepare('UPDATE workspace_users SET setup_expires = 0 WHERE id = ?').run(invited.account.id);
  await member.post(base + '/activate').send({ code: invited.code, password: memberPassword }).expect(400);
  const replacement = await admin.post(base + '/users/' + invited.account.id + '/setup').send({}).expect(200);
  await activate(member, replacement.body.data.code);
  await second.post(base + '/login').send({ username: 'teammate', password: memberPassword }).expect(200);
  await member.post(base + '/password').send({ currentPassword: memberPassword, password: 'replacement-pass-123' }).expect(200);
  await member.get('/api/graph').expect(200);
  await second.get('/api/graph').expect(401);
  await member.post(base + '/logout').send({}).expect(200);
  await member.get('/api/graph').expect(401);
});

test('saved views belong to the account that created them, including viewers', async () => {
  const admin = request.agent(app);
  const reader = request.agent(app);
  await admin.post(base + '/login').send({ username: 'stef-admin', password: adminPassword }).expect(200);
  const invited = await invite(admin, 'view-owner', 'viewer');
  await activate(reader, invited.code);
  const settings = { selectedId: 'auth-service', layout: 'TB', depth: 2, scope: 'focus', search: 'auth', type: 'SERVICE', source: '', target: '' };
  const saved = await reader.post(base + '/views').send({ name: 'Auth map', settings }).expect(200);
  const [view] = saved.body.data;
  expect(view.settings).toEqual(settings);
  expect((await admin.get(base + '/views')).body.data).toEqual([]);
  await admin.delete(base + '/views/' + view.id).expect(404);
  expect((await reader.get(base + '/views')).body.data).toHaveLength(1);
  await reader.delete(base + '/views/' + view.id).expect(200);
});

test('team notifications follow applied ownership changes and stay private to subscribers', async () => {
  const admin = request.agent(app);
  const reader = request.agent(app);
  await admin.post(base + '/login').send({ username: 'stef-admin', password: adminPassword }).expect(200);
  const invited = await invite(admin, 'subscriber', 'viewer');
  await activate(reader, invited.code);
  await reader.post(base + '/subscriptions').send({ team: 'commerce' }).expect(200);
  const initial = (await admin.get('/api/reviews/versions/live')).body.data;
  const version = (await admin.post('/api/reviews/imports').send({
    name: 'Checkout rollout', files: [{ name: 'shop.yaml', content: 'service: Checkout\ntype: APPLICATION\nowner: Commerce' }]
  }).expect(200)).body.data;
  expect((await reader.get(base + '/notifications')).body.data.unread).toBe(0);
  await admin.post('/api/reviews/apply/' + version.id).send({ liveRevision: 'outdated', versionRevision: version.revision }).expect(409);
  expect((await reader.get(base + '/notifications')).body.data.unread).toBe(0);
  await admin.post('/api/reviews/apply/' + version.id).send({ liveRevision: initial.revision, versionRevision: version.revision }).expect(200);
  const inbox = (await reader.get(base + '/notifications')).body.data;
  expect(inbox.items).toEqual([expect.objectContaining({ proposed: version.id, teams: ['Commerce'], actor: 'stef-admin', kind: 'applied' })]);
  expect((await admin.get(base + '/notifications')).body.data.items).toEqual([]);
  const after = (await reader.post(base + '/notifications/read').send({ through: inbox.items[0].id }).expect(200)).body.data;
  expect(after.unread).toBe(0);
});

test('pre-merge requests notify subscribers once and keep the reviewed revision immutable', async () => {
  const admin = request.agent(app);
  const author = request.agent(app);
  const follower = request.agent(app);
  await admin.post(base + '/login').send({ username: 'stef-admin', password: adminPassword }).expect(200);
  await activate(author, (await invite(admin, 'topology-author', 'editor')).code);
  await activate(follower, (await invite(admin, 'topology-reviewer', 'viewer')).code);
  const initial = (await author.get('/api/reviews/versions/live')).body.data;
  const draft = (await author.post('/api/reviews/drafts').send({ sourceId: 'live', name: 'Warehouse rollout' }).expect(200)).body.data;
  const update = (await author.patch('/api/reviews/drafts/' + draft.id).send({
    revision: draft.revision, edit: { operation: 'addComponent', name: 'Warehouse Review API', type: 'SERVICE', owner: 'Fulfillment Review' }
  }).expect(200)).body.data;
  const selection = { base: draft.baseId, proposed: draft.id, baseRevision: initial.revision, proposedRevision: update.revision };
  const review = (agent, request = selection) => agent.post('/api/reviews/requests').send(request);
  expect((await review(author).expect(200)).body.data).toEqual({ status: 'no-subscribers', recipientCount: 0 });
  await follower.post(base + '/subscriptions').send({ team: 'fulfillment review' }).expect(200);
  await review(follower).expect(403);
  await review(author, { ...selection, proposedRevision: draft.revision }).expect(409);

  const send = await Promise.all([review(author).expect(200), review(author).expect(200)]);
  expect(send.map(response => response.body.data.status).sort()).toEqual(['already-requested', 'requested']);
  expect(send.every(response => response.body.data.recipientCount === 1)).toBe(true);
  const inbox = (await follower.get(base + '/notifications').expect(200)).body.data;
  expect(inbox.unread).toBe(1);
  expect(inbox.items).toEqual([expect.objectContaining({
    kind: 'request', base: draft.baseId, actor: 'topology-author', teams: ['Fulfillment Review']
  })]);
  expect(inbox.items[0].proposed).not.toBe(draft.id);
  const requested = inbox.items[0].proposed;
  await author.patch('/api/reviews/drafts/' + draft.id).send({
    revision: update.revision, edit: { operation: 'removeComponent', id: 'warehouse-review-api' }
  }).expect(200);
  const compare = (await follower.get('/api/reviews/compare').query({ base: draft.baseId, proposed: requested }).expect(200)).body.data;
  expect(compare.proposed).toMatchObject({ kind: 'snapshot', revision: update.revision });
  expect(compare.diff.addedNodes.map(node => node.name)).toEqual(['Warehouse Review API']);
  expect((await admin.get(base + '/notifications').expect(200)).body.data.items).toEqual([]);
  expect((await author.get('/api/reviews/versions/live')).body.data.revision).toBe(initial.revision);
  expect(getDatabase().prepare("SELECT COUNT(*) count FROM workspace_audit WHERE action = 'review.requested'").get().count).toBe(1);
});
