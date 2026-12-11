const fs = require('node:fs');
const path = require('node:path');
const { importManifests } = require('../src/reviews/topology');
const { compareGraphs, markdown } = require('../src/reviews/compare');

function load(directory) {
  const files = fs.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.ya?ml$/i.test(entry.name))
    .map(entry => {
      const filename = path.join(entry.parentPath, entry.name);
      if (fs.statSync(filename).size > 1024 * 1024) throw new Error('Manifest exceeds 1 MB: ' + filename);
      return { name: path.relative(directory, filename), content: fs.readFileSync(filename, 'utf8') };
    });
  return files.length ? importManifests(files) : { nodes: [], edges: [] };
}

try {
  const [before, after] = process.argv.slice(2);
  if (!before || !after) throw new Error('Usage: node review-topology.js BASE_DIRECTORY PROPOSED_DIRECTORY');
  const base = { name: 'Base revision', graph: load(before) };
  const proposed = { name: 'Proposed revision', graph: load(after) };
  process.stdout.write(markdown(compareGraphs(base.graph, proposed.graph), base, proposed));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
