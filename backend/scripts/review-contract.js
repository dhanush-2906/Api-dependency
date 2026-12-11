const fs = require('node:fs');
const { basename } = require('node:path');
const { compareContracts } = require('../src/reviews/contracts');
const { contractMarkdown } = require('../src/reviews/contractReport');

function readContract(path) {
  if (fs.statSync(path).size > 1024 * 1024) throw new Error('Contract exceeds 1 MB: ' + path);
  return { name: basename(path), content: fs.readFileSync(path, 'utf8') };
}

try {
  const [baseline, proposed, ...options] = process.argv.slice(2);
  if (!baseline || !proposed || options.length > 1 || options.some(option => option !== '--fail-on-breaking')) {
    throw new Error('Usage: node review-contract.js BASELINE PROPOSED [--fail-on-breaking]');
  }
  const report = compareContracts(readContract(baseline), readContract(proposed));
  process.stdout.write(contractMarkdown(report));
  if (options.includes('--fail-on-breaking') && report.breakingCount > 0) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
