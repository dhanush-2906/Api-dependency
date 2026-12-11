const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const config = require('../src/config');

function openReadonly(filename) {
  return new Database(filename, { readonly: true, fileMustExist: true });
}

function verify(db) {
  const findings = db.pragma('integrity_check', { simple: true });
  if (findings !== 'ok' || db.pragma('foreign_key_check').length) throw new Error('SQLite integrity check failed.');
  for (const table of ['user_components', 'seed_component_updates', 'topology_versions', 'workspace_users', 'workspace_audit']) {
    db.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get();
  }
  for (const [table, field] of [['topology_versions', 'graph'], ['active_topology', 'graph']]) {
    for (const row of db.prepare('SELECT ' + field + ' FROM ' + table).iterate()) {
      const data = JSON.parse(row[field]);
      if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) throw new Error('A topology record is unreadable.');
    }
  }
}

async function backup(destination) {
  if (fs.existsSync(destination)) throw new Error('Backup destination already exists.');
  const source = openReadonly(config.sqliteDbPath);
  let directory;
  try {
    directory = fs.mkdtempSync(path.join(path.dirname(destination), '.workspace-backup-'));
    const temporary = path.join(directory, 'backup.db');
    await source.backup(temporary);
    fs.chmodSync(temporary, 0o600);
    const copy = new Database(temporary, { fileMustExist: true });
    try {
      // Restoring a backup starts with new sessions and new setup links.
      copy.transaction(() => {
        copy.prepare('DELETE FROM workspace_sessions').run();
        copy.prepare('DELETE FROM topology_proposals').run();
        copy.prepare('UPDATE workspace_users SET setup_hash = NULL, setup_expires = NULL').run();
      })();
      copy.pragma('journal_mode = DELETE');
      verify(copy);
    } finally {
      copy.close();
    }
    fs.linkSync(temporary, destination);
    console.log('Verified backup saved to ' + destination);
  } finally {
    source.close();
    if (directory) fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function main() {
  const [command, file] = process.argv.slice(2);
  if (!file || !['create', 'verify'].includes(command) || process.argv.length !== 4) {
    throw new Error('Usage: node backend/scripts/backup-workspace.js create|verify FILE');
  }
  if (command === 'create') return backup(path.resolve(file));
  const db = openReadonly(file);
  try {
    verify(db);
    console.log('SQLite and stored topologies verified.');
  } finally { db.close(); }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
