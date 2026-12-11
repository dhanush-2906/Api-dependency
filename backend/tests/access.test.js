const express = require('express');
const request = require('supertest');
const workspaceAccess = require('../src/workspaceAccess');

const workspace = password => express().use(workspaceAccess(password, true)).use((req, res) => res.sendStatus(200));

test('production keeps graph and modifications private while exposing the health probe', async () => {
  const app = workspace('test-password');
  await request(app).get('/api/health').expect(200);
  await request(app).get('/api/graph').expect(401);
  await request(app).post('/api/components/reset').expect(401);
  await request(app).get('/api/graph').auth('operator', 'test-password').expect(200);
  await request(app).post('/api/components/reset').auth('operator', 'test-password')
    .set('Origin', 'https://another.example').expect(403);
  await request(workspace('')).get('/api/graph').expect(503);
});
