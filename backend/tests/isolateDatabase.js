// Each suite owns its SQLite state, including destructive reset and restart tests.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-tests-'));
process.env.SQLITE_DB_PATH = path.join(directory, 'test.db');
process.env.HF_TOKEN = '';
process.env.WORKSPACE_PASSWORD = '';
afterAll(() => {
  require('../src/database/sqlite').closeDatabase();
  fs.rmSync(directory, { recursive: true, force: true });
});
