const { execFileSync } = require('node:child_process');
const { importManifests } = require('../src/reviews/topology');
const { reviewPullRequest } = require('../src/reviews/prReview');

const configuration = '.github/dependency-review.json';
const topologyDirectory = 'backend/data';
const fileLimit = 1024 * 1024;
const emptyGraph = { nodes: [], edges: [] };
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function git(args) {
  return execFileSync('git', ['--literal-pathspecs', ...args], { encoding: 'utf8', maxBuffer: 8 * fileLimit });
}

function tree(revision, paths) {
  const output = git(['ls-tree', '-rlz', '--full-tree', revision, '--', ...paths]);
  return new Map(output.split('\0').filter(Boolean).map(entry => {
    const delimiter = entry.indexOf('\t');
    const [mode, type, oid, size] = entry.slice(0, delimiter).split(/\s+/);
    return [entry.slice(delimiter + 1), { mode, type, oid, size: Number(size) }];
  }));
}

function load(entries, path, name = path) {
  const entry = entries.get(path);
  if (!entry) return undefined;
  if (entry.type !== 'blob' || !['100644', '100755'].includes(entry.mode)) {
    throw new Error(path + ' must be a regular file.');
  }
  if (entry.size > fileLimit) throw new Error(path + ' exceeds the 1 MiB review file limit.');
  return { name, content: git(['cat-file', 'blob', entry.oid]) };
}

function isPath(value, extension) {
  return typeof value === 'string' && value.length <= 250 && extension.test(value) &&
    !/[\u0000-\u001f\u007f:\\]/.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..');
}

function readConfig(revision) {
  const file = load(tree(revision, [configuration]), configuration);
  if (!file) return { contracts: new Map(), traces: [] };
  let data;
  try {
    data = JSON.parse(file.content);
  } catch {
    throw new Error(configuration + ' must contain valid JSON.');
  }
  if (!object(data) || Object.keys(data).some(key => !['contracts', 'traces'].includes(key))) {
    throw new Error(configuration + ' accepts contracts and traces.');
  }
  const { contracts = {}, traces = [] } = data;
  if (!object(contracts) || Object.keys(contracts).length > 50 ||
      Object.entries(contracts).some(([id, path]) => id.length > 120 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || !isPath(path, /\.(?:ya?ml|json)$/i))) {
    throw new Error('Configure up to 50 provider IDs with repository-relative OpenAPI file paths.');
  }
  if (new Set(Object.values(contracts)).size !== Object.keys(contracts).length) {
    throw new Error('Map each OpenAPI file to one provider ID.');
  }
  if (!Array.isArray(traces) || traces.length > 20 || traces.some(path => !isPath(path, /\.json$/i))) {
    throw new Error('Configure up to 20 repository-relative OTLP JSON trace files.');
  }
  return { contracts: new Map(Object.entries(contracts)), traces: [...new Set(traces)] };
}

function manifests(entries) {
  return [...entries.keys()].filter(path => path.startsWith(topologyDirectory + '/') && /\.ya?ml$/i.test(path));
}

function loadGraph(entries, files) {
  if (!files.length) return emptyGraph;
  if (files.length > 250) throw new Error('Choose up to 250 topology YAML files.');
  return importManifests(files.map(path => load(entries, path, path.slice(topologyDirectory.length + 1))));
}

function compareRevisions(baseRef, headRef) {
  const head = git(['rev-parse', '--verify', '--end-of-options', headRef + '^{commit}']).trim();
  const target = git(['rev-parse', '--verify', '--end-of-options', baseRef + '^{commit}']).trim();
  const base = git(['merge-base', target, head]).trim();
  const prior = readConfig(base);
  const next = readConfig(head);
  const providers = [...new Set([...prior.contracts.keys(), ...next.contracts.keys()])].sort();
  const paths = [topologyDirectory, ...new Set([...prior.contracts.values(), ...next.contracts.values(), ...prior.traces])];
  const beforeTree = tree(base, paths);
  const afterTree = tree(head, paths);
  const beforeManifests = manifests(beforeTree);
  const afterManifests = manifests(afterTree);
  const topologyChanged = beforeManifests.length !== afterManifests.length || beforeManifests.some(path => {
    const before = beforeTree.get(path);
    const after = afterTree.get(path);
    return before.oid !== after?.oid || before.mode !== after.mode;
  });
  const contracts = [];
  for (const provider of providers) {
    // A mapping removed in the proposed revision still covers the previous path.
    const beforePath = prior.contracts.get(provider) || next.contracts.get(provider);
    const afterPath = next.contracts.get(provider) || beforePath;
    const beforeEntry = beforeTree.get(beforePath);
    const afterEntry = afterTree.get(afterPath);
    if (!beforeEntry && !afterEntry) {
      throw new Error('The OpenAPI file for ' + provider + ' is missing from both revisions.');
    }
    if (beforePath === afterPath && beforeEntry?.oid === afterEntry?.oid && beforeEntry?.mode === afterEntry?.mode) continue;
    contracts.push({ provider, before: load(beforeTree, beforePath), after: load(afterTree, afterPath) });
  }
  const baseGraph = topologyChanged || contracts.length ? loadGraph(beforeTree, beforeManifests) : emptyGraph;
  const proposedGraph = topologyChanged ? loadGraph(afterTree, afterManifests) : baseGraph;
  const traces = contracts.some(contract => contract.before)
    ? prior.traces.map(path => {
      const file = load(beforeTree, path);
      if (!file) throw new Error('Baseline trace file is missing: ' + path);
      return file;
    })
    : [];
  return reviewPullRequest({
    base: { name: base.slice(0, 12), graph: baseGraph },
    proposed: { name: head.slice(0, 12), graph: proposedGraph },
    contracts, traces
  });
}

try {
  const [base, head, ...options] = process.argv.slice(2);
  if (!base || !head || options.length > 1 || options.some(option => option !== '--fail-on-breaking')) {
    throw new Error('Usage: node review-pr.js BASE_REVISION HEAD_REVISION [--fail-on-breaking]');
  }
  const report = compareRevisions(base, head);
  process.stdout.write(report.markdown);
  if (options.includes('--fail-on-breaking') && report.breakingCount) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
