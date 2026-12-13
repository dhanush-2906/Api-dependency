const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const healthRoutes = require('./routes/health.routes');
const componentRoutes = require('./routes/component.routes');
const graphRoutes = require('./routes/graph.routes');
const impactRoutes = require('./routes/impact.routes');
const analysisRoutes = require('./routes/analysis.routes');
const metricsRoutes = require('./routes/metrics.routes');
const validationRoutes = require('./routes/validation.routes');
const aiRoutes = require('./routes/ai.routes');
const { receiveGitHubReview } = require('./reviews/githubReview');

const datasetService = require('./services/dataset.service');

// Initialize dataset into memory
datasetService.initialize();

const app = express();
app.disable('x-powered-by');

const production = process.env.NODE_ENV === 'production';
const password = process.env.WORKSPACE_PASSWORD;
const workspaceAccess = require('./workspaceAccess');
if (!production && !password) app.use(cors((req, callback) => {
  callback(null, { origin: !require('./accounts/store').hasAccounts() });
}));
app.use('/api/account', require('./routes/accounts.routes')(password, production));
app.post('/api/integrations/github', express.raw({ type: 'application/json', limit: '512kb', inflate: false }), receiveGitHubReview);
const access = workspaceAccess(password, production);
app.use((req, res, next) => /^\/api(?:\/|$)/i.test(req.path)
  ? access(req, res, next)
  : next());
app.use(['/api/reviews/imports', '/api/reviews/contracts', '/api/reviews/kubernetes', '/api/ai/graph/preview'], express.json({ limit: '2mb' }));
app.use('/api/reviews/telemetry', express.json({ limit: '10mb' }));
app.use(express.json());

// API Routes
app.use('/api/health', healthRoutes);
app.use('/api/components', componentRoutes);
app.use('/api/graph', graphRoutes);
app.use('/api/impact', impactRoutes);
app.use('/api/analysis', analysisRoutes);
app.use('/api/metrics', metricsRoutes);
app.use('/api/validation', validationRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/reviews', require('./routes/review.routes'));

app.use('/api', (req, res) => res.status(404).json({ success: false, error: 'Unknown API route' }));

// Serve built React frontend in production
const frontendDist = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  // SPA fallback — serve index.html for all non-API routes
  app.get('*', (req, res) => {
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
} else {
  // 404 Handler (dev mode — no built frontend)
  app.use((req, res, next) => {
    res.status(404).json({
      success: false,
      error: `Route not found: ${req.method} ${req.originalUrl}`
    });
  });
}

// Central Error Handler
app.use((err, req, res, next) => {
  if (!err.status || err.status >= 500) console.error('Server error:', err);
  res.status(err.status || 500).json({
    success: false,
    error: process.env.NODE_ENV === 'production' && (!err.status || err.status >= 500)
      ? 'Internal server error' : err.message || 'Internal server error'
  });
});

module.exports = app;
