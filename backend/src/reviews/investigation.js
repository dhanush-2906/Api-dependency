const { adjacency, walk } = require('./compare');
const { edgeKey, requireInput } = require('./topology');

function investigate(graph, incidentTargets) {
  requireInput(Array.isArray(incidentTargets) && incidentTargets.length >= 1 && incidentTargets.length <= 20 &&
    incidentTargets.every(id => typeof id === 'string'), 'Choose 1–20 affected components.');
  const targets = new Set(incidentTargets);
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  requireInput([...targets].every(id => nodes.has(id)), 'Each affected component must be present in the selected topology.');
  const links = adjacency(graph, true);
  const edges = new Map(graph.edges.map(edge => [edgeKey(edge), edge]));
  const candidates = new Map();
  for (const target of targets) {
    const routes = walk(links, target);
    for (const provider of routes.keys()) {
      if (targets.has(provider)) continue;
      let candidate = candidates.get(provider);
      if (!candidate) {
        const node = nodes.get(provider);
        candidate = { id: provider, name: node.name, owner: node.metadata?.ownership?.owner || null,
          reachableTargets: 0, totalHops: 0, routes: [] };
        candidates.set(provider, candidate);
      }
      const path = [];
      const signals = [];
      for (let component = provider; component !== null; component = routes.get(component)) {
        path.push(nodes.get(component).name);
        const next = routes.get(component);
        const edge = edges.get(edgeKey({ source: component, target: next }));
        if (edge?.observed) {
          const { count, errors, lastSeen } = edge.observed;
          signals.push({ provider: nodes.get(component).name, consumer: nodes.get(next).name, count, errors, lastSeen });
        }
      }
      candidate.reachableTargets++;
      candidate.totalHops += path.length - 1;
      candidate.routes.push({ target: nodes.get(target).name, path, signals });
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.reachableTargets - a.reachableTargets ||
    (a.totalHops / a.reachableTargets) - (b.totalHops / b.reachableTargets) || a.name.localeCompare(b.name));
  return { totalCandidates: ranked.length, targets: [...targets].map(id => nodes.get(id).name), candidates: ranked.slice(0, 20) };
}

module.exports = { investigate };
