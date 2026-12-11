const { pathStepBudget } = require('../graph/analysisBudget');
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
  const targetRoutes = new Map();
  for (const target of targets) {
    const parents = walk(links, target);
    const distances = new Map([[target, 0]]);
    targetRoutes.set(target, { parents, distances });
    // Breadth-first discovery visits the parent before its dependent.
    for (const [provider, parent] of parents) {
      if (parent === null) continue;
      const distance = distances.get(parent) + 1;
      distances.set(provider, distance);
      if (targets.has(provider)) continue;
      let candidate = candidates.get(provider);
      if (!candidate) {
        const node = nodes.get(provider);
        candidate = { id: provider, name: node.name, owner: node.metadata?.ownership?.owner || null,
          reachableTargets: 0, totalHops: 0, routes: [] };
        candidates.set(provider, candidate);
      }
      candidate.reachableTargets++;
      candidate.totalHops += distance;
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.reachableTargets - a.reachableTargets ||
    (a.totalHops / a.reachableTargets) - (b.totalHops / b.reachableTargets) || a.name.localeCompare(b.name));
  let remaining = pathStepBudget;
  const top = ranked.slice(0, 20);
  for (const candidate of top) {
    for (const [target, { parents, distances }] of targetRoutes) {
      const distance = distances.get(candidate.id);
      if (distance === undefined || distance + 1 > remaining) continue;
      remaining -= distance + 1;
      const path = [];
      const signals = [];
      for (let component = candidate.id; component !== null; component = parents.get(component)) {
        path.push(nodes.get(component).name);
        const next = parents.get(component);
        const edge = edges.get(edgeKey({ source: component, target: next }));
        if (edge?.observed) {
          const { count, errors, lastSeen } = edge.observed;
          signals.push({ provider: nodes.get(component).name, consumer: nodes.get(next).name, count, errors, lastSeen });
        }
      }
      candidate.routes.push({ target: nodes.get(target).name, path, signals });
    }
  }
  return { totalCandidates: ranked.length, targets: [...targets].map(id => nodes.get(id).name), candidates: top };
}

module.exports = { investigate };
