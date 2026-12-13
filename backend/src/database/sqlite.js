/**
 * SQLite Database Connection & Schema Initialization
 * Uses `better-sqlite3` for robust, high-performance synchronous persistence.
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('../config');

let dbInstance = null;

const notificationSchema = `
  CREATE TABLE IF NOT EXISTS workspace_notifications (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES workspace_users(id) ON DELETE CASCADE,
    teams TEXT NOT NULL,
    base_id TEXT REFERENCES topology_versions(id),
    proposed_id TEXT REFERENCES topology_versions(id),
    pull_request_url TEXT,
    title TEXT NOT NULL,
    actor TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'applied' CHECK (kind IN ('applied', 'request', 'pull-request')),
    created_at TEXT NOT NULL,
    read_at TEXT,
    CHECK ((kind = 'pull-request' AND pull_request_url IS NOT NULL AND base_id IS NULL AND proposed_id IS NULL)
      OR (kind <> 'pull-request' AND pull_request_url IS NULL AND base_id IS NOT NULL AND proposed_id IS NOT NULL))
  );
`;

function migrateNotifications(db) {
  const columns = db.pragma('table_info(workspace_notifications)').map(column => column.name);
  if (!columns.includes('pull_request_url')) {
    db.transaction(() => {
      db.exec('ALTER TABLE workspace_notifications RENAME TO workspace_notifications_legacy');
      db.exec(notificationSchema);
      const kind = columns.includes('kind') ? 'kind' : "'applied'";
      db.exec('INSERT INTO workspace_notifications (id, user_id, teams, base_id, proposed_id, title, actor, kind, created_at, read_at) ' +
        'SELECT id, user_id, teams, base_id, proposed_id, title, actor, ' + kind +
        ', created_at, read_at FROM workspace_notifications_legacy');
      db.exec('DROP TABLE workspace_notifications_legacy');
    })();
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_workspace_notifications ON workspace_notifications(user_id, id DESC)');
}

/**
 * Initializes SQLite database connection and sets up schema idempotently.
 * @param {string} [dbPath] 
 * @returns {Database.Database}
 */
function initDatabase(dbPath = config.sqliteDbPath) {
  if (dbInstance && dbInstance.name === dbPath) {
    return dbInstance;
  }

  // Ensure parent directory exists
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);

  // Enable WAL mode for high concurrency & foreign keys
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  // Schema: 1. User Created Components
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_components (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      dependencies TEXT NOT NULL DEFAULT '[]',
      consumers TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS seed_component_updates (
      id TEXT PRIMARY KEY,
      type TEXT,
      dependencies TEXT,
      consumers TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deleted_seed_components (
      id TEXT PRIMARY KEY,
      deleted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')),
      password_hash TEXT,
      setup_hash TEXT UNIQUE,
      setup_expires INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES workspace_users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workspace_sessions_user ON workspace_sessions(user_id);

    CREATE TABLE IF NOT EXISTS workspace_views (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES workspace_users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      settings TEXT NOT NULL,
      UNIQUE(user_id, name)
    );

    CREATE TABLE IF NOT EXISTS team_subscriptions (
      user_id TEXT NOT NULL REFERENCES workspace_users(id) ON DELETE CASCADE,
      team_key TEXT NOT NULL,
      team_label TEXT NOT NULL,
      PRIMARY KEY (user_id, team_key)
    );

    CREATE TABLE IF NOT EXISTS workspace_audit (
      id INTEGER PRIMARY KEY,
      actor TEXT NOT NULL,
      actor_id TEXT,
      action TEXT NOT NULL,
      subject TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS topology_proposals (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      graph TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS topology_versions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('snapshot', 'draft')),
      base_id TEXT REFERENCES topology_versions(id),
      created_at TEXT NOT NULL,
      graph TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS topology_review_notes (
      id INTEGER PRIMARY KEY,
      base_id TEXT NOT NULL REFERENCES topology_versions(id),
      proposed_id TEXT NOT NULL REFERENCES topology_versions(id),
      decision TEXT NOT NULL CHECK (decision IN ('comment', 'approved', 'changes requested')),
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_review_notes_pair ON topology_review_notes(base_id, proposed_id, id);

    CREATE TABLE IF NOT EXISTS topology_review_requests (
      proposed_version_id TEXT NOT NULL REFERENCES topology_versions(id),
      baseline_revision TEXT NOT NULL,
      proposed_revision TEXT NOT NULL,
      recipient_count INTEGER NOT NULL,
      PRIMARY KEY (proposed_version_id, baseline_revision, proposed_revision)
    );

    CREATE TABLE IF NOT EXISTS github_review_deliveries (
      repository TEXT NOT NULL,
      pull_number INTEGER NOT NULL,
      base_sha TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'complete', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL,
      PRIMARY KEY (repository, pull_number, base_sha, head_sha)
    );
    CREATE INDEX IF NOT EXISTS idx_github_review_pending ON github_review_deliveries(status, next_attempt_at);

    CREATE TABLE IF NOT EXISTS topology_sync_state (
      source TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      input_hash TEXT,
      live_revision TEXT,
      baseline_id TEXT REFERENCES topology_versions(id),
      snapshot_id TEXT REFERENCES topology_versions(id),
      checked_at TEXT NOT NULL,
      imported_at TEXT,
      details TEXT,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS active_topology (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      graph TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_user_components_name ON user_components(name);
  `);

  if (!db.pragma('table_info(topology_review_notes)').some(column => column.name === 'actor')) {
    db.exec('ALTER TABLE topology_review_notes ADD COLUMN actor TEXT');
  }
  db.exec(notificationSchema);
  migrateNotifications(db);

  // Migrate legacy JSON mutations if present and SQLite database is currently empty
  migrateLegacyJsonIfPresent(db, dir);

  dbInstance = db;
  return db;
}

/**
 * Migrates legacy `ecosystem-mutations.json` data into SQLite if the tables are empty.
 * Preserves the JSON file and saves a backup.
 */
function migrateLegacyJsonIfPresent(db, dataDir) {
  try {
    const legacyPath = path.join(dataDir, 'ecosystem-mutations.json');
    if (!fs.existsSync(legacyPath)) return;

    const backupPath = path.join(dataDir, 'ecosystem-mutations.backup.json');

    // If backup already exists, migration was previously done — never re-migrate
    if (fs.existsSync(backupPath)) return;

    // Check if SQLite is already populated
    const countUser = db.prepare('SELECT COUNT(*) as count FROM user_components').get().count;
    const countUpdates = db.prepare('SELECT COUNT(*) as count FROM seed_component_updates').get().count;
    const countDeleted = db.prepare('SELECT COUNT(*) as count FROM deleted_seed_components').get().count;

    if (countUser > 0 || countUpdates > 0 || countDeleted > 0) {
      return; // Already has data, skip migration
    }

    const raw = fs.readFileSync(legacyPath, 'utf8');
    const parsed = JSON.parse(raw);
    const now = new Date().toISOString();

    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO user_components (id, name, type, dependencies, consumers, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const insertUpdate = db.prepare(`
      INSERT OR REPLACE INTO seed_component_updates (id, type, dependencies, consumers, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    const insertDeleted = db.prepare(`
      INSERT OR IGNORE INTO deleted_seed_components (id, deleted_at)
      VALUES (?, ?)
    `);

    const migrateTx = db.transaction(() => {
      // 1. User Components
      if (Array.isArray(parsed.components)) {
        for (const c of parsed.components) {
          const compId = c._id || c.id || c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
          insertUser.run(
            compId,
            c.name,
            c.type || 'SERVICE',
            JSON.stringify(c.dependencies || []),
            JSON.stringify(c.consumers || []),
            now,
            now
          );
        }
      }

      // 2. Seed Updates
      if (parsed.updates && typeof parsed.updates === 'object') {
        for (const [id, patch] of Object.entries(parsed.updates)) {
          insertUpdate.run(
            id,
            patch.type || null,
            patch.dependencies !== undefined ? JSON.stringify(patch.dependencies) : null,
            patch.consumers !== undefined ? JSON.stringify(patch.consumers) : null,
            now
          );
        }
      }

      // 3. Deleted Seed Components
      if (Array.isArray(parsed.deletedIds)) {
        for (const id of parsed.deletedIds) {
          insertDeleted.run(id, now);
        }
      }
    });

    migrateTx();

    // Create a backup of legacy JSON
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(legacyPath, backupPath);
    }
  } catch (err) {
    console.error('Warning: Failed to migrate legacy JSON to SQLite:', err.message);
  }
}

/**
 * Returns the singleton database instance.
 * @returns {Database.Database}
 */
function getDatabase() {
  if (!dbInstance) {
    return initDatabase();
  }
  return dbInstance;
}

/**
 * Closes the database connection (useful for testing & clean shutdowns).
 */
function closeDatabase() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {}
    dbInstance = null;
  }
}

module.exports = {
  initDatabase,
  getDatabase,
  closeDatabase
};
