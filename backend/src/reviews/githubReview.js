const { createHmac, timingSafeEqual } = require('node:crypto');
const config = require('../config');
const { getDatabase } = require('../database/sqlite');
const { recipientsForComponents, notifyPullRequest } = require('../accounts/notifications');
const { append } = require('../accounts/audit');
const { adjacency } = require('./compare');
const { configuration, parseReviewConfig } = require('./prConfig');
const versions = require('./store');

const shaPattern = /^[a-f0-9]{40}$/;
const repositoryPattern = /^[a-z0-9-]+\/(?!\.{1,2}$)[a-z0-9_.-]+$/;
const reviewActions = new Set(['opened', 'reopened', 'synchronize', 'ready_for_review']);
const retryLimit = 5;
const match = 'repository = ? AND pull_number = ? AND base_sha = ? AND head_sha = ?';
const identity = job => [job.repository, job.pull_number, job.base_sha, job.head_sha];

function enabled() {
  return Boolean(config.githubReviewSecret && repositoryPattern.test(config.githubReviewRepository));
}

function signatureMatches(body, header) {
  if (!Buffer.isBuffer(body) || !/^sha256=[a-f0-9]{64}$/i.test(header || '')) return false;
  const expected = createHmac('sha256', config.githubReviewSecret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(header.slice(7), 'hex'));
}

function receiveGitHubReview(req, res) {
  if (!enabled()) return res.sendStatus(404);
  if (!signatureMatches(req.body, req.get('x-hub-signature-256'))) return res.sendStatus(401);
  let payload;
  try {
    payload = JSON.parse(req.body);
  } catch {
    return res.sendStatus(400);
  }
  const repository = payload?.repository?.full_name;
  if (typeof repository !== 'string' || repository.toLowerCase() !== config.githubReviewRepository) {
    return res.sendStatus(403);
  }
  const pull = payload.pull_request;
  if (req.get('x-github-event') !== 'pull_request' || !reviewActions.has(payload.action) || pull?.draft) {
    return res.sendStatus(204);
  }
  if (!Number.isSafeInteger(payload.number) || payload.number < 1 ||
      !shaPattern.test(pull?.base?.sha || '') || !shaPattern.test(pull?.head?.sha || '')) {
    return res.sendStatus(400);
  }
  getDatabase().prepare(`
    INSERT INTO github_review_deliveries
      (repository, pull_number, base_sha, head_sha, next_attempt_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(repository, pull_number, base_sha, head_sha) DO UPDATE SET
      status = 'pending', attempts = 0, next_attempt_at = excluded.next_attempt_at
    WHERE github_review_deliveries.status = 'failed'
  `).run(config.githubReviewRepository, payload.number, pull.base.sha, pull.head.sha, Date.now());
  return res.sendStatus(202);
}

async function githubJson(path, { allowMissing = false } = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'api-dependency-visualizer'
  };
  if (config.githubReviewToken) headers.Authorization = 'Bearer ' + config.githubReviewToken;
  const response = await fetch('https://api.github.com' + path, {
    headers, redirect: 'error', signal: AbortSignal.timeout(12000)
  });
  if (allowMissing && response.status === 404) return null;
  if (!response.ok) throw new Error('GitHub API returned HTTP ' + response.status + '.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 24 * 1024 * 1024) throw new Error('GitHub response exceeds the review import size budget.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function sameRevision(pull, job) {
  return pull.state === 'open' && !pull.draft && pull.head?.sha === job.head_sha && pull.base?.sha === job.base_sha;
}

async function changedPaths(endpoint, count) {
  if (!Number.isInteger(count) || count < 0 || count > 3000) {
    throw new Error('The pull request exceeds the GitHub changed-file listing limit.');
  }
  const paths = new Set();
  let seen = 0;
  for (let page = 1; page <= Math.ceil(count / 100); page++) {
    const files = await githubJson(endpoint + '/files?per_page=100&page=' + page);
    if (!Array.isArray(files)) throw new Error('GitHub returned an invalid changed-file list.');
    seen += files.length;
    for (const file of files) {
      if (typeof file.filename === 'string') paths.add(file.filename);
      if (typeof file.previous_filename === 'string') paths.add(file.previous_filename);
    }
  }
  if (seen !== count) throw new Error('The changed-file list moved while it was being read.');
  return paths;
}

async function baselineContracts(repositoryEndpoint, baseSha) {
  const file = await githubJson(repositoryEndpoint + '/contents/' + configuration + '?ref=' + baseSha, { allowMissing: true });
  if (!file) return parseReviewConfig(null).contracts;
  if (file.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string' || file.size > 1024 * 1024) {
    throw new Error('The baseline dependency review configuration must be a regular file under 1 MiB.');
  }
  return parseReviewConfig(Buffer.from(file.content, 'base64').toString('utf8')).contracts;
}

function impactedComponents(graph, paths, contracts) {
  const roots = graph.nodes.filter(node => {
    if (paths.has(contracts.get(node.id))) return true;
    const file = node.sourceFile;
    if (typeof file !== 'string' || !/\.ya?ml$/i.test(file)) return false;
    return paths.has(file.startsWith('backend/data/') ? file : 'backend/data/' + file);
  }).map(node => node.id);
  const affected = new Set(roots);
  const queue = [...affected];
  const links = adjacency(graph);
  for (let i = 0; i < queue.length; i++) {
    for (const target of links.get(queue[i]) || []) {
      if (affected.has(target)) continue;
      affected.add(target);
      queue.push(target);
    }
  }
  return graph.nodes.filter(node => affected.has(node.id));
}

async function loadReview(job) {
  const repositoryEndpoint = '/repos/' + job.repository;
  const endpoint = repositoryEndpoint + '/pulls/' + job.pull_number;
  const pull = await githubJson(endpoint);
  if (!sameRevision(pull, job)) return null;
  const [paths, contracts] = await Promise.all([
    changedPaths(endpoint, pull.changed_files), baselineContracts(repositoryEndpoint, job.base_sha)
  ]);
  const current = await githubJson(endpoint);
  if (!sameRevision(current, job)) return null;
  const title = typeof current.title === 'string' ? current.title.replace(/\s+/g, ' ').trim().slice(0, 160) : '';
  return {
    paths, contracts, title: 'PR #' + job.pull_number + (title ? ' · ' + title : ''),
    url: 'https://github.com/' + job.repository + '/pull/' + job.pull_number
  };
}

async function processNextGitHubReview(now = Date.now()) {
  if (!enabled()) return false;
  const db = getDatabase();
  const job = db.prepare(`
    SELECT * FROM github_review_deliveries WHERE repository = ? AND status = 'pending' AND next_attempt_at <= ?
    ORDER BY next_attempt_at, rowid LIMIT 1
  `).get(config.githubReviewRepository, now);
  if (!job) return false;
  try {
    const review = await loadReview(job);
    db.transaction(() => {
      const done = db.prepare("UPDATE github_review_deliveries SET status = 'complete' WHERE " + match + " AND status = 'pending'");
      if (!done.run(...identity(job)).changes || !review) return;
      const impacted = impactedComponents(versions.read('live').graph, review.paths, review.contracts);
      const subscribers = recipientsForComponents(impacted);
      if (!subscribers.size) return;
      notifyPullRequest(subscribers, review.title, review.url);
      append({ id: null, username: 'GitHub' }, 'review.github.notified', review.url);
    }).immediate();
  } catch {
    const attempts = job.attempts + 1;
    const status = attempts >= retryLimit ? 'failed' : 'pending';
    db.prepare('UPDATE github_review_deliveries SET status = ?, attempts = ?, next_attempt_at = ? WHERE ' +
      match + " AND status = 'pending'").run(status, attempts, now + 15000 * 2 ** (attempts - 1), ...identity(job));
    if (status === 'failed') console.error('Could not import the GitHub review for pull request #' + job.pull_number + '.');
  }
  return true;
}

function startGitHubReviews() {
  let timer;
  let running;
  let stopped = false;
  function poll() {
    running = processNextGitHubReview().catch(() => {
      console.error('Could not check for GitHub review deliveries.');
    }).finally(() => {
      if (!stopped) timer = setTimeout(poll, 2000).unref();
    });
  }
  if (enabled()) poll();
  return async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  };
}

module.exports = { enabled, receiveGitHubReview, processNextGitHubReview, startGitHubReviews };
