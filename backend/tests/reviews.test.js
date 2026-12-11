const request = require('supertest');
const app = require('../src/app');
const dataset = require('../src/services/dataset.service');
const { closeDatabase } = require('../src/database/sqlite');
const { compareGraphs } = require('../src/reviews/compare');
const { importManifests } = require('../src/reviews/topology');

const api = request(app);
const root = '/api/reviews';
const live = () => api.get(root + '/versions/live').then(response => response.body.data);
const importGraph = content => importManifests([{ name: 'services.yaml', content }]);

test('a changed edge explains newly exposed applications and flags introduced cycles', () => {
  const base = importGraph('service: Catalog\nconsumers: [Pricing]\n---\nservice: Checkout\ntype: APPLICATION\nowner: Commerce');
  const proposed = importGraph('service: Catalog\nconsumers: [Pricing]\n---\nservice: Pricing\nconsumers: [Checkout]\n---\nservice: Checkout\ntype: APPLICATION\nowner: Commerce\nconsumers: [Catalog]');
  const result = compareGraphs(base, proposed);
  const exposure = result.newlyExposed[0];
  expect(exposure.application.metadata.ownership.owner).toBe('Commerce');
  expect(exposure.findings.find(item => item.sourceId === 'catalog')).toMatchObject({
    changed: [{ source: 'pricing', target: 'checkout' }],
    path: [{ id: 'catalog' }, { id: 'pricing' }, { id: 'checkout' }]
  });
  expect(result.introducedCycles).toHaveLength(2);
  expect(compareGraphs(proposed, base).noLongerExposed[0].findings).toHaveLength(2);
});

test('a reverse edge closes an existing one-way route', () => {
  const before = importGraph('service: Catalog\nconsumers: [Pricing]');
  const after = importGraph('service: Catalog\nconsumers: [Pricing]\n---\nservice: Pricing\nconsumers: [Catalog]');
  expect(compareGraphs(before, after).introducedCycles).toEqual([
    expect.objectContaining({ source: 'pricing', target: 'catalog' })
  ]);
});

test('Backstage imports preserve namespaces, API direction, and ownership', () => {
  const graph = importGraph(`apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: catalog
  namespace: commerce
spec:
  owner: group:commerce
  providesApis: [products]
---
apiVersion: backstage.io/v1alpha1
kind: Component
metadata:
  name: portal
  namespace: commerce
spec:
  type: website
  consumesApis: [products]
`);
  expect(graph.edges.map(({ source, target }) => [source, target])).toEqual([
    ['component-commerce-catalog', 'api-commerce-products'],
    ['api-commerce-products', 'component-commerce-portal']
  ]);
  expect(graph.nodes.find(item => item.id === 'component-commerce-catalog').metadata.ownership.owner).toBe('group:commerce');
});

test('drafts persist independently, reject stale edits and can be applied and rolled back', async () => {
  const baseline = await live();
  const draftResponse = await api.post(root + '/drafts').send({ name: 'Routing proposal' }).expect(200);
  const draft = draftResponse.body.data;
  const change = { operation: 'addRelationship', source: 'payment-gateway', target: 'admin-console' };
  const update = await api.patch(root + '/drafts/' + draft.id).send({ revision: draft.revision, edit: change }).expect(200);
  await api.patch(root + '/drafts/' + draft.id).send({ revision: draft.revision, edit: change }).expect(409);
  expect((await live()).revision).toBe(baseline.revision);
  closeDatabase();
  dataset.initialize();
  const compared = await api.get(root + '/compare').query({ base: draft.baseId, proposed: draft.id }).expect(200);
  expect(compared.body.data.markdown).toContain('Payment Gateway → Admin Console');
  const applyUrl = root + '/apply/' + draft.id;
  await api.post(applyUrl).send({ liveRevision: 'stale', versionRevision: update.body.data.revision }).expect(409);
  const applied = await api.post(applyUrl).send({ liveRevision: baseline.revision, versionRevision: update.body.data.revision }).expect(200);
  closeDatabase();
  dataset.initialize();
  expect((await live()).revision).toBe(update.body.data.revision);
  await api.post(root + '/apply/' + applied.body.data.previousId).send({
    liveRevision: update.body.data.revision, versionRevision: baseline.revision
  }).expect(200);
  expect((await live()).revision).toBe(baseline.revision);
});

test('manifest preview and invalid imports leave snapshots and live state untouched', async () => {
  const start = await live();
  const list = (await api.get(root + '/versions')).body.data;
  const files = [{ name: 'services.yaml', content: 'service: Shop\nconsumers: [Portal]' }];
  const preview = await api.post(root + '/imports').send({ files }).expect(200);
  expect(preview.body.data.nodes).toHaveLength(2);
  await api.post(root + '/imports').send({ files: [...files, ...files], name: 'Duplicate' }).expect(400);
  expect((await api.get(root + '/versions')).body.data).toEqual(list);
  expect((await live()).revision).toBe(start.revision);
});

test('review decisions are tied to a stable pair of saved snapshots', async () => {
  const before = (await api.post(root + '/snapshots').send({ name: 'Baseline' })).body.data;
  const after = (await api.post(root + '/snapshots').send({ name: 'Proposal' })).body.data;
  const note = { base: before.id, proposed: after.id, decision: 'approved', note: 'Checked checkout behavior.' };
  await api.post(root + '/notes').send(note).expect(200);
  await api.post(root + '/notes').send({ ...note, proposed: 'live' }).expect(400);
  const result = (await api.get(root + '/compare').query({ base: before.id, proposed: after.id })).body.data;
  expect(result.notes).toEqual([expect.objectContaining({ decision: note.decision, note: note.note })]);
});
