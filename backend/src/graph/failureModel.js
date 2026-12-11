/**
 * Required dependencies propagate unavailability. Optional dependencies can
 * degrade a consumer. A fallback group is available if any member is available.
 * Evaluate to a fixed point so cycles and simultaneous roots are handled.
 */
function simulateTopologyFailure(graph, roots, prepared = prepareFailureModel(graph)) {
  const { outgoing, groups } = prepared;
  const queue = [...new Set(roots)];
  const rootIds = new Set(queue);
  const unavailable = new Map(queue.map(id => [id, { parent: null, distance: 0 }]));
  const missingByGroup = new Map();
  const optionalLosses = new Map();
  for (let index = 0; index < queue.length; index++) {
    const source = queue[index];
    for (const edge of outgoing.get(source) || []) {
      if (unavailable.has(edge.target)) continue;
      const reason = { parent: source, distance: unavailable.get(source).distance + 1, requirement: edge.requirement || 'required' };
      if (edge.requirement === 'optional') {
        if (!optionalLosses.has(edge.target)) optionalLosses.set(edge.target, reason);
        continue;
      }
      if (edge.requirement === 'fallback') {
        const key = groupKey(edge);
        const missing = (missingByGroup.get(key) || 0) + 1;
        missingByGroup.set(key, missing);
        if (missing < groups.get(key).length) continue;
        reason.group = edge.fallbackGroup;
        reason.providers = groups.get(key);
      }
      unavailable.set(edge.target, reason);
      queue.push(edge.target);
    }
  }

  const degraded = new Map([...optionalLosses].filter(([id]) => !unavailable.has(id)));
  const protectedByFallback = [];
  for (const [key] of missingByGroup) {
    const [target, group] = JSON.parse(key);
    if (unavailable.has(target)) continue;
    const providers = groups.get(key);
    protectedByFallback.push({ target, group, lost: providers.filter(id => unavailable.has(id)),
      available: providers.filter(id => !unavailable.has(id)) });
  }
  return { rootIds, unavailable, degraded, protectedByFallback };
}

const groupKey = edge => JSON.stringify([edge.target, edge.fallbackGroup]);

function prepareFailureModel(graph) {
  const outgoing = new Map();
  const groups = new Map();
  for (const edge of graph.edges) {
    if (!outgoing.has(edge.source)) outgoing.set(edge.source, []);
    outgoing.get(edge.source).push(edge);
    if (edge.requirement === 'fallback') {
      const key = groupKey(edge);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(edge.source);
    }
  }
  return { outgoing, groups };
}

module.exports = { simulateTopologyFailure, prepareFailureModel };
