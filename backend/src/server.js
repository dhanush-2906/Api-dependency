const app = require('./app');
const config = require('./config');

if (process.env.NODE_ENV === 'production' && !process.env.WORKSPACE_PASSWORD && !require('./accounts/store').hasAccounts()) {
  throw new Error('Set WORKSPACE_PASSWORD before starting the production workspace.');
}

const server = app.listen(config.port, () => {
  console.log(`Backend server running on http://localhost:${config.port}`);
});

const shutdown = () => server.close(() => require('./database/sqlite').closeDatabase());
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

module.exports = server;
