const app = require('./app');
const config = require('./config');
const { startTopologySync } = require('./reviews/sync');
const { startGitHubReviews } = require('./reviews/githubReview');

if (process.env.NODE_ENV === 'production' && !process.env.WORKSPACE_PASSWORD && !require('./accounts/store').hasAccounts()) {
  throw new Error('Set WORKSPACE_PASSWORD before starting the production workspace.');
}

const server = app.listen(config.port, () => {
  console.log(`Backend server running on http://localhost:${config.port}`);
});

const stopTopologySync = startTopologySync();
const stopGitHubReviews = startGitHubReviews();
const shutdown = () => server.close(async () => {
  await Promise.all([stopTopologySync(), stopGitHubReviews()]);
  require('./database/sqlite').closeDatabase();
});
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

module.exports = server;
