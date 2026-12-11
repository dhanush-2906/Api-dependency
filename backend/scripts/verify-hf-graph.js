const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dotenv = require('dotenv');
const request = require('supertest');
const { expected, checkCheckoutGraph } = require('../tests/fixtures/checkCheckoutGraph');

async function verify() {
  const local = process.argv[2] === '--local';
  if (!local && !process.env.HF_TOKEN?.trim()) {
    throw new Error('Set HF_TOKEN to verify model-assisted extraction. Run with --local for an offline check.');
  }

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-graph-'));
  process.env.SQLITE_DB_PATH = path.join(directory, 'verification.db');
  process.env.NODE_ENV = 'test';
  process.env.WORKSPACE_PASSWORD = '';
  if (local) process.env.HF_TOKEN = '';

  const { closeDatabase } = require('../src/database/sqlite');
  try {
    const api = request(require('../src/app'));
    const before = (await api.get('/api/reviews/versions/live').expect(200)).body.data;
    const previewResponse = await api.post('/api/ai/graph/preview').send({ description: expected.description });
    assert.equal(previewResponse.status, 200, 'Graph preview endpoint status');
    const preview = previewResponse.body.data;
    assert.equal(preview.extraction, local ? 'local' : 'model', preview.modelIssue || 'Expected extraction method');
    checkCheckoutGraph(preview.graph);
    const draft = (await api.post('/api/ai/graph/draft').send({ id: preview.id, name: 'Checkout verification' }).expect(200)).body.data;
    const comparison = (await api.get('/api/reviews/compare').query({ base: draft.baseId, proposed: draft.id }).expect(200)).body.data;
    checkCheckoutGraph(comparison.proposed.graph);
    const live = (await api.get('/api/reviews/versions/live').expect(200)).body.data;
    assert.equal(live.revision, before.revision, 'The draft must leave live topology unchanged');
    console.log(`${preview.extraction} extraction: ${preview.graph.nodes.length} correct components and ${preview.graph.edges.length} correct directed relationships. Draft saved and live topology unchanged.`);
  } finally {
    closeDatabase();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

dotenv.config({ path: path.join(__dirname, '../.env') });
verify().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
