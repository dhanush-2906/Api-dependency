const express = require('express');
const router = express.Router();
const { getDatabase } = require('../database/sqlite');

router.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    getDatabase().prepare('SELECT 1 FROM workspace_users LIMIT 1').get();
  } catch {
    return res.status(503).json({ status: 'DOWN' });
  }
  res.json({
    status: 'UP',
    timestamp: new Date().toISOString(),
    service: 'API Dependency Visualizer & Change Impact Analyzer'
  });
});

module.exports = router;
