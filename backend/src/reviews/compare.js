const { createHash } = require('node:crypto');
const { edgeKey } = require('./topology');

const index = (items, key) => new Map(items.map(item => [key(item), item]));
const ownership = node => node.metadata?.ownership || {};
const details = node => [node.name, node.type, ...['owner', 'repository', 'runbook', 'tests'].map(key => ownership(node)[key] ?? '')];

const evidence = edge => JSON.stringify([Boolean(edge.observedOnly), edge.observed ?? null]);

function revision(graph) {
  const nodes = graph.nodes.map(node => [node.id, ...details(node)]).sort();
  const edges = graph.edges.map(edge => [edgeKey(edge), evidence(edge)]).sort(([left], [right]) => left.localeCompare(right));
  return createHash('sha256').update(JSON.stringify([nodes, edges])).digest('hex');
}

function adjacency(graph, reverse = false) {
  const links = new Map(graph.nodes.map(node => [node.id, []]));
  for (const { source, target } of graph.edges) {
    links.get(reverse ? target : source).push(reverse ? source : target);
  }
  return links;
}

function walk(links, start) {
  const parents = new Map();
  if (!links.has(start)) return parents;
  const queue = [start];
  parents.set(start, null);
  for (let i = 0; i < queue.length; i++) {
    for (const next of links.get(queue[i])) {
      if (parents.has(next)) continue;
      parents.set(next, queue[i]);
      queue.push(next);
    }
  }
  return parents;
}

// Traverse upstream from each app. Reconstruct only the shortest paths that
// explain new or removed exposure, with the changed edges that prove the delta.
function exposure(before, after, changedEdges) {
  const beforeLinks = adjacency(before, true);
  const afterLinks = adjacency(after, true);
  const nodes = index(after.nodes, node => node.id);
  const edgeKeys = new Set(changedEdges.map(edgeKey));
  let remaining = 2000;
  return after.nodes.filter(node => node.type === 'APPLICATION').flatMap(application => {
    const previous = walk(beforeLinks, application.id);
    const current = walk(afterLinks, application.id);
    const findings = [];
    let findingCount = 0;
    for (const sourceId of current.keys()) {
      if (sourceId === application.id || previous.has(sourceId)) continue;
      findingCount++;
      if (remaining === 0 || findings.length === 100) continue;
      remaining--;
      const path = [];
      const changed = [];
      for (let id = sourceId; id !== null; id = current.get(id)) {
        path.push({ id, name: nodes.get(id).name });
        const target = current.get(id);
        if (edgeKeys.has(edgeKey({ source: id, target }))) changed.push({ source: id, target });
      }
      findings.push({ sourceId, path, changed });
    }
    return findingCount ? [{ application, findings, findingCount }] : [];
  });
}

function blastRadiusChanges(base, proposed, beforeLinks, afterLinks) {
  const nodes = index([...base.nodes, ...proposed.nodes], node => node.id);
  return [...nodes.values()].flatMap(node => {
    const before = Math.max(0, walk(beforeLinks, node.id).size - 1);
    const after = Math.max(0, walk(afterLinks, node.id).size - 1);
    return before === after ? [] : [{ node, before, after }];
  }).sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before));
}

function survivingRoutes(removedEdges, links, nodes) {
  // Explain direct removals that leave the same consumer reachable indirectly.
  const result = [];
  for (const { source, target } of removedEdges) {
    if (source === target) continue;
    const parents = walk(links, source);
    if (!parents.has(target)) continue;
    const path = [];
    for (let id = target; id !== null; id = parents.get(id)) path.unshift(nodes.get(id).name);
    result.push({ source, target, path });
    if (result.length === 100) break;
  }
  return result;
}

function compareGraphs(base, proposed) {
  const baselineNodes = index(base.nodes, node => node.id);
  const proposedNodes = index(proposed.nodes, node => node.id);
  const baselineEdges = index(base.edges, edgeKey);
  const proposedEdges = index(proposed.edges, edgeKey);
  const addedNodes = proposed.nodes.filter(node => !baselineNodes.has(node.id));
  const removedNodes = base.nodes.filter(node => !proposedNodes.has(node.id));
  const changedNodes = proposed.nodes.flatMap(node => {
    const before = baselineNodes.get(node.id);
    return before && JSON.stringify(details(before)) !== JSON.stringify(details(node)) ? [{ before, after: node }] : [];
  });
  const addedEdges = proposed.edges.filter(edge => !baselineEdges.has(edgeKey(edge)));
  const removedEdges = base.edges.filter(edge => !proposedEdges.has(edgeKey(edge)));
  const changedEvidence = proposed.edges.filter(edge => {
    const prior = baselineEdges.get(edgeKey(edge));
    return prior && evidence(prior) !== evidence(edge);
  });
  const beforeLinks = adjacency(base);
  const afterLinks = adjacency(proposed);
  const checked = new Map();
  const introducedCycles = addedEdges.filter(edge => {
    if (!checked.has(edge.target)) {
      checked.set(edge.target, walk(afterLinks, edge.target));
    }
    return checked.get(edge.target).has(edge.source);
  });
  return {
    addedNodes, removedNodes, changedNodes, addedEdges, removedEdges, introducedCycles, changedEvidence,
    newlyExposed: exposure(base, proposed, addedEdges),
    noLongerExposed: exposure(proposed, base, removedEdges),
    blastRadiusChanges: blastRadiusChanges(base, proposed, beforeLinks, afterLinks),
    survivingRoutes: survivingRoutes(removedEdges, afterLinks, proposedNodes)
  };
}

function markdown(report, base, proposed) {
  const escape = value => String(value).replace(/[\\`*_{}\[\]()<>~|!#]/g, '\\$&');
  const names = index([...base.graph.nodes, ...proposed.graph.nodes], node => node.id);
  const relationship = edge => escape(names.get(edge.source).name) + ' → ' + escape(names.get(edge.target).name);
  const lines = [
    '# Dependency change review', '', '**Baseline:** ' + escape(base.name), '**Proposed:** ' + escape(proposed.name), '',
    '| Components added | Removed | Edited | Relationships added | Removed |',
    '| ---: | ---: | ---: | ---: | ---: |',
    '| ' + [report.addedNodes.length, report.removedNodes.length, report.changedNodes.length, report.addedEdges.length, report.removedEdges.length].join(' | ') + ' |',
    '', 'Exposure is estimated from relationships in the selected topologies, including trace observations when available.', ''
  ];
  for (const [heading, groups] of [['New potential exposure', report.newlyExposed], ['Removed potential exposure', report.noLongerExposed]]) {
    lines.push('## ' + heading, '');
    if (!groups.length) lines.push('None for applications.', '');
    const ordered = [...groups].sort((a, b) => (ownership(a.application).owner || '').localeCompare(ownership(b.application).owner || ''));
    for (const { application, findings, findingCount } of ordered) {
      lines.push('### ' + escape(application.name));
      if (ownership(application).owner) lines.push('Owner: ' + escape(ownership(application).owner));
      if (ownership(application).tests) lines.push('Test suite: ' + escape(ownership(application).tests));
      lines.push('');
      for (const { path, changed } of findings) {
        lines.push('- ' + path.map(node => escape(node.name)).join(' → ') +
          (changed.length ? ' · Changed relationships: ' + changed.map(relationship).join(', ') : ''));
      }
      if (findingCount > findings.length) lines.push('- ' + (findingCount - findings.length) + ' additional upstream providers.');
      if (heading === 'New potential exposure') {
        lines.push('', 'Verify how ' + escape(application.name) + ' behaves when the newly reachable providers are unavailable.');
      }
      lines.push('');
    }
  }
  lines.push('## Topology changes', '',
    ...report.addedNodes.map(node => '- Added component: ' + escape(node.name)),
    ...report.removedNodes.map(node => '- Removed component: ' + escape(node.name)),
    ...report.changedNodes.map(({ before, after }) => '- Edited component: ' + escape(before.name) + ' → ' + escape(after.name)),
    ...report.addedEdges.map(edge => '- Added relationship: ' + relationship(edge) + (edge.observedOnly ? ' (observed only)' : '')),
    ...report.changedEvidence.map(edge => '- Updated evidence: ' + relationship(edge)),
    ...report.removedEdges.map(edge => '- Removed relationship: ' + relationship(edge)));
  if (report.introducedCycles.length) lines.push('', '## New dependency cycles', '',
    ...report.introducedCycles.map(edge => '- A cycle includes ' + relationship(edge)));
  if (report.blastRadiusChanges.length) lines.push('', '## Blast radius changes', '',
    ...report.blastRadiusChanges.map(({ node, before, after }) => '- ' + escape(node.name) + ': ' + before + ' → ' + after + ' reachable components'));
  if (report.survivingRoutes.length) lines.push('', '## Remaining routes after relationship removal', '',
    ...report.survivingRoutes.map(({ path }) => '- ' + path.map(escape).join(' → ')));
  return lines.join('\n') + '\n';
}

module.exports = { revision, compareGraphs, markdown, adjacency, walk };
