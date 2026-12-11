const { getDatabase } = require('../database/sqlite');
const { compareGraphs } = require('../reviews/compare');
const { ensure } = require('./store');

const key = value => value.trim().toLowerCase();
const owner = node => node.metadata?.ownership?.owner;

function inbox(userId) {
  const db = getDatabase();
  return {
    subscriptions: db.prepare('SELECT team_key AS key, team_label AS label FROM team_subscriptions WHERE user_id = ? ORDER BY team_label').all(userId),
    unread: db.prepare('SELECT COUNT(*) AS count FROM workspace_notifications WHERE user_id = ? AND read_at IS NULL').get(userId).count,
    items: db.prepare(`
      SELECT id, title, actor, teams, base_id AS base, proposed_id AS proposed, created_at AS createdAt, read_at AS readAt
      FROM workspace_notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50
    `).all(userId).map(row => ({ ...row, teams: JSON.parse(row.teams) }))
  };
}

function subscribe(userId, team) {
  ensure(typeof team === 'string' && team.trim() && team.trim().length <= 120 && !/[\u0000-\u001f]/.test(team),
    'Enter the team name used in component ownership.');
  const db = getDatabase();
  const count = db.prepare('SELECT COUNT(*) AS count FROM team_subscriptions WHERE user_id = ?').get(userId).count;
  ensure(count < 50, 'You can follow up to 50 teams.', 409);
  db.prepare('INSERT OR IGNORE INTO team_subscriptions VALUES (?, ?, ?)').run(userId, key(team), team.trim());
  return inbox(userId);
}

function unsubscribe(userId, team) {
  getDatabase().prepare('DELETE FROM team_subscriptions WHERE user_id = ? AND team_key = ?').run(userId, team);
  return inbox(userId);
}

function markRead(userId, through) {
  ensure(Number.isSafeInteger(through) && through > 0, 'Choose a valid notification.');
  getDatabase().prepare('UPDATE workspace_notifications SET read_at = ? WHERE user_id = ? AND id <= ? AND read_at IS NULL')
    .run(new Date().toISOString(), userId, through);
  return inbox(userId);
}

function affectedTeams(base, proposed) {
  const diff = compareGraphs(base, proposed);
  const baseNodes = new Map(base.nodes.map(node => [node.id, node]));
  const proposedNodes = new Map(proposed.nodes.map(node => [node.id, node]));
  const changedIds = new Set([
    ...diff.addedNodes.map(node => node.id), ...diff.removedNodes.map(node => node.id),
    ...diff.changedNodes.map(entry => entry.after.id), ...diff.blastRadiusChanges.map(entry => entry.node.id),
    ...diff.newlyExposed.map(entry => entry.application.id), ...diff.noLongerExposed.map(entry => entry.application.id),
    ...[...diff.addedEdges, ...diff.removedEdges, ...diff.changedPolicies.map(entry => entry.after)].flatMap(edge => [edge.source, edge.target])
  ]);
  const result = new Map();
  for (const id of changedIds) {
    for (const node of [baseNodes.get(id), proposedNodes.get(id)]) {
      const name = node && owner(node);
      if (name) result.set(key(name), name);
    }
  }
  return result;
}

function recipients(base, proposed) {
  const recipients = new Map();
  const subscriptions = getDatabase().prepare(`
    SELECT s.user_id AS userId, s.team_key AS teamKey FROM team_subscriptions s
    JOIN workspace_users u ON u.id = s.user_id WHERE u.enabled = 1 AND u.password_hash IS NOT NULL
  `).all();
  if (!subscriptions.length) return recipients;
  const teams = affectedTeams(base, proposed);
  for (const row of subscriptions) {
    if (!teams.has(row.teamKey)) continue;
    if (!recipients.has(row.userId)) recipients.set(row.userId, []);
    recipients.get(row.userId).push(teams.get(row.teamKey));
  }
  return recipients;
}

function notifyApplied(subscribers, base, proposed, actor) {
  const insert = getDatabase().prepare(`
    INSERT INTO workspace_notifications (user_id, teams, base_id, proposed_id, title, actor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const timestamp = new Date().toISOString();
  for (const [id, teams] of subscribers) {
    insert.run(id, JSON.stringify(teams), base.id, proposed.id, proposed.name, actor.username, timestamp);
  }
}

module.exports = { inbox, subscribe, unsubscribe, markRead, recipients, notifyApplied };
