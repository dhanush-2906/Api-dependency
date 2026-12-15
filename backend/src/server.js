const app = require('./app');
const config = require('./config');
const { startTopologySync } = require('./reviews/sync');
const { startGitHubReviews, enabled } = require('./reviews/githubReview');

if (process.env.NODE_ENV === 'production') {
  if (!require('./accounts/store').hasAccounts() && (process.env.WORKSPACE_PASSWORD || '').trim().length < 12) {
    throw new Error('Set WORKSPACE_PASSWORD to a random setup key of at least 12 characters before first start.');
  }
  const origin = process.env.WORKSPACE_ORIGIN;
  if (origin && (!origin.startsWith('https://') || !URL.canParse(origin) || new URL(origin).origin !== origin)) {
    throw new Error('WORKSPACE_ORIGIN must be an exact HTTPS origin without a trailing slash.');
  }
  if ((config.githubReviewRepository || config.githubReviewSecret) && !enabled()) {
    throw new Error('Set both GITHUB_REVIEW_REPOSITORY (owner/name) and GITHUB_REVIEW_WEBHOOK_SECRET.');
  }
}

const port = Number(config.port);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT.');
const server = app.listen(port, () => {
  console.log(`Workspace listening on port ${server.address().port}`);
});

const stopTopologySync = startTopologySync();
const stopGitHubReviews = startGitHubReviews();
async function shutdown() {
  process.off('SIGTERM', shutdown);
  process.off('SIGINT', shutdown);
  const drained = new Promise(resolve => server.close(resolve));
  await Promise.all([drained, stopTopologySync(), stopGitHubReviews()]);
  require('./database/sqlite').closeDatabase();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

module.exports = server;
