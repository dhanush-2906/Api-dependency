const request = require('supertest');
const app = require('../src/app');
const { compareContracts } = require('../src/reviews/contracts');

const contract = (paths, schemas = {}, version = '1.0') => ({
  name: version + '.json',
  content: JSON.stringify({ openapi: '3.1.0', info: { version }, paths, components: { schemas } })
});
const response = schema => ({ responses: { 200: { content: { 'application/json': { schema } } } } });

test('detects removed operations and response fields behind local recursive references', () => {
  const schema = { $ref: '#/components/schemas/Item' };
  const baseline = contract({ '/items': { get: response(schema), delete: response(schema) } }, {
    Item: { type: 'object', properties: { id: { type: 'string' }, next: schema } }
  });
  const proposed = contract({ '/items': { get: response(schema) } }, {
    Item: { type: 'object', properties: { next: schema } }
  }, '2.0');
  const { findings } = compareContracts(baseline, proposed);
  expect(findings).toEqual([
    expect.objectContaining({ severity: 'breaking', message: 'Response field removed', location: 'Response 200 application/json.id' }),
    expect.objectContaining({ severity: 'breaking', message: 'Operation removed', method: 'DELETE' })
  ]);
});

test('applies variance to requests and responses and identifies newly required parameters', () => {
  const version = (accepted, returned, required) => contract({
    '/items': {
      post: {
        ...response({ type: 'string', enum: returned }),
        parameters: [{ name: 'limit', in: 'query', required, schema: { type: 'integer' } }],
        requestBody: { content: { 'application/json': { schema: { type: 'string', enum: accepted } } } }
      }
    }
  });
  const report = compareContracts(version(['a', 'b'], ['ok'], false), version(['a'], ['ok', 'retry'], true));
  expect(report.findings.filter(item => item.severity === 'breaking')).toHaveLength(3);
});

test('reports unresolved remote references without treating them as removed response fields', async () => {
  const baseline = contract({ '/items': { get: response({ properties: { id: { type: 'string' } } }) } });
  const proposed = contract({ '/items': { get: response({ $ref: 'https://example.invalid/schema' }) } });
  const res = await request(app).post('/api/reviews/contracts').send({ baseline, proposed }).expect(200);
  expect(res.body.data.findings).toEqual([]);
  expect(res.body.data.warnings).toEqual(expect.arrayContaining([expect.stringContaining('Unsupported')]));
  await request(app).post('/api/reviews/contracts').send({ baseline, proposed: { name: 'bad.yaml', content: 'swagger: 2.0' } }).expect(400);
});
