const { compareGraphs, changedComponentIds, markdown } = require('./compare');
const { compareContracts } = require('./contracts');
const { contractMarkdown } = require('./contractReport');
const { importTelemetry, annotateConsumers } = require('./telemetry');

const emptyContract = name => ({ name, content: '{"openapi":"3.0.3","paths":{}}' });
const escape = value => String(value).replace(/[\\\x60*_{}\[\]()<>~|!#]/g, '\\$&');
const nested = (report, levels = 1) => report.trimEnd()
  .replace(/^#+(?= )/gm, heading => '#'.repeat(levels) + heading);

function reviewPullRequest({ base, proposed, contracts, traces }) {
  const topology = base.graph !== proposed.graph ? compareGraphs(base.graph, proposed.graph) : null;
  const affected = topology ? changedComponentIds(topology) : new Set();
  const observed = contracts.some(contract => contract.before) && traces.length
    ? importTelemetry(traces, base.graph)
    : null;
  const coverage = [];
  let breakingCount = 0;
  const reviews = contracts.map(({ provider, before, after }) => {
    const report = compareContracts(
      before || emptyContract('Contract absent at baseline'),
      after || emptyContract('Contract absent in the proposed revision')
    );
    breakingCount += report.breakingCount;
    const graph = before ? (observed?.graph || base.graph) : proposed.graph;
    const providerNode = graph.nodes.find(node => node.id === provider);
    if (providerNode) {
      report.usage = annotateConsumers(report, graph, provider);
      affected.add(provider);
      if (report.breakingCount || report.findings.some(item => item.severity === 'review')) {
        for (const candidate of report.usage.candidates) affected.add(candidate.id);
        for (const operation of report.usage.operations) {
          for (const caller of operation.observed) affected.add(caller.id);
        }
      }
    } else {
      coverage.push('Provider ' + provider + ' is absent from the comparison topology. Contract findings still apply.');
    }
    return { provider: providerNode?.name || provider, report };
  });

  const impacted = new Map();
  for (const node of [...base.graph.nodes, ...proposed.graph.nodes]) {
    if (!affected.has(node.id)) continue;
    const { owner, tests } = node.metadata?.ownership || {};
    if (!owner && !tests) continue;
    const key = JSON.stringify([node.id, owner?.toLowerCase(), tests]);
    impacted.set(key, { name: node.name, owner, tests });
  }
  const lines = [
    '# Pull request change review', '',
    '**Comparison** ' + escape(base.name) + ' → ' + escape(proposed.name), '',
    '**OpenAPI contracts reviewed** ' + reviews.length,
    '**Breaking contract findings** ' + breakingCount, '',
    '## Owners and test suites', ''
  ];
  for (const { name, owner, tests } of impacted.values()) {
    lines.push('- **' + escape(name) + '**' + (owner ? ' · Owner ' + escape(owner) : '') +
      (tests ? ' · Test suite ' + escape(tests) : ''));
  }
  if (!impacted.size) lines.push('No ownership or test metadata for the affected components.');
  lines.push('');

  if (coverage.length) lines.push('## Coverage notes', '', ...coverage.map(note => '- ' + escape(note)), '');
  if (reviews.length) {
    lines.push('## OpenAPI changes', '',
      observed
        ? 'Caller evidence comes from the baseline trace sample (' + observed.summary.received + ' spans).'
        : 'Caller coverage uses declared relationships.',
      'Topology candidates are declared direct consumers. An observed caller has a trace match for the specific method and route.', '');
    for (const { provider, report } of reviews) {
      lines.push('### ' + escape(provider), '', nested(contractMarkdown(report), 3), '');
    }
  } else {
    lines.push('## OpenAPI changes', '', 'No changes to configured contracts.', '');
  }
  lines.push(topology
    ? nested(markdown(topology, base, proposed))
    : '## Topology changes\n\nNo changes to topology manifests.');
  return { breakingCount, markdown: lines.join('\n') + '\n' };
}

module.exports = { reviewPullRequest };
