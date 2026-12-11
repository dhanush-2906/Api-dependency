const labels = { breaking: 'Breaking', review: 'Review', notice: 'Notice' };

function testCheck(finding) {
  if (finding.severity === 'notice') return null;
  if (finding.message === 'Operation removed') return 'Verify consumers have migrated to a supported endpoint.';
  if (/response/i.test(finding.message) || finding.location.startsWith('Response')) return 'Run consumer deserialization and contract tests.';
  if (/request|parameter/i.test(finding.message) || finding.location.startsWith('Request')) return 'Replay a request that passed against the baseline.';
  return 'Verify the baseline client behavior against the proposed API.';
}

function contractMarkdown(report) {
  const escape = value => String(value).replace(/[\\`*_{}\[\]()<>~|!#]/g, '\\$&').replace(/\s*\n\s*/g, ' ');
  const usage = new Map(report.usage?.operations.map(item => [item.method + ' ' + item.path, item.observed]));
  const lines = ['# OpenAPI contract review', '',
    escape(report.baseline.name) + ' (' + escape(report.baseline.version) + ') → ' +
    escape(report.proposed.name) + ' (' + escape(report.proposed.version) + ')', ''];
  if (!report.findings.length) lines.push('No findings in the supported checks.', '');
  for (const item of report.findings) {
    const route = item.method + ' ' + item.path;
    const location = item.location !== route ? ' · ' + escape(item.location) : '';
    lines.push('- **' + labels[item.severity] + ' · ' + escape(route) + '** · ' + escape(item.message) + location);
    const check = testCheck(item);
    if (check) lines.push('  - ' + check);
    const consumers = usage.get(route);
    if (consumers?.length) lines.push('  - Observed callers: ' + consumers.map(caller => escape(caller.name) + ' (' + caller.count + ')').join(', '));
  }
  if (report.usage?.candidates.length) lines.push('', 'Topology review candidates: ' + report.usage.candidates.map(caller => escape(caller.name)).join(', '));
  if (report.omitted) lines.push('', report.omitted + ' findings omitted because the report reached its limit.');
  if (report.warnings.length) lines.push('', '## Manual coverage checks', '', ...report.warnings.map(warning => '- ' + escape(warning)));
  if (report.omittedWarnings) lines.push('', report.omittedWarnings + ' additional coverage checks omitted.');
  return lines.join('\n') + '\n';
}

module.exports = { contractMarkdown, testCheck };
