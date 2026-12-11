const { pathStepBudget } = require('./analysisBudget');

/**
 * Impact Path Finder.
 * Computes human-readable and structured paths from root to reachable downstream targets.
 */

// Prune branches that cannot reach the target and bound the remaining path search.
function findPathsBetween(graph, startId, targetId, maxPaths = 10) {
  if (maxPaths < 1 || !graph.hasComponent(startId) || !graph.hasComponent(targetId)) return [];
  const reverseQueue = [targetId];
  const shortestNext = new Map([[targetId, null]]);
  for (let index = 0; index < reverseQueue.length; index++) {
    const target = reverseQueue[index];
    for (const upstream of graph.reverseAdjacency.get(target) || []) {
      if (shortestNext.has(upstream)) continue;
      shortestNext.set(upstream, target);
      reverseQueue.push(upstream);
    }
  }
  if (!shortestNext.has(startId)) return [];
  const frame = id => ({ id, next: (graph.forwardAdjacency.get(id) || []).values() });
  const stack = [frame(startId)];
  const onPath = new Set([startId]);
  const paths = [];
  let remaining = Math.max(pathStepBudget, graph.edges.length * 2);
  while (stack.length && paths.length < maxPaths && remaining-- > 0) {
    const current = stack.at(-1);
    if (current.id === targetId) {
      paths.push(stack.map(entry => entry.id));
      onPath.delete(stack.pop().id);
      continue;
    }
    const next = current.next.next();
    if (next.done) {
      onPath.delete(stack.pop().id);
    } else if (!onPath.has(next.value) && shortestNext.has(next.value)) {
      onPath.add(next.value);
      stack.push(frame(next.value));
    }
  }
  if (!paths.length) {
    const shortest = [];
    for (let id = startId; id !== null; id = shortestNext.get(id)) shortest.push(id);
    paths.push(shortest);
  }
  return paths;
}

// Return one shortest explanation per reachable component. Enumerating every
// simple path duplicates explanations exponentially on converging branches.
function generateImpactPaths(graph, rootId) {
  if (!graph.hasComponent(rootId)) return [];
  const queue = [rootId];
  const parent = new Map([[rootId, null]]);
  const paths = [];
  let remaining = pathStepBudget;
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    for (const targetId of graph.forwardAdjacency.get(current) || []) {
      if (parent.has(targetId)) continue;
      parent.set(targetId, current);
      queue.push(targetId);
      const nodeIds = [];
      for (let id = targetId; id !== null; id = parent.get(id)) {
        nodeIds.push(id);
        if (--remaining <= 0) return paths;
      }
      nodeIds.reverse();
      const nodeNames = nodeIds.map(id => graph.getComponent(id).name);
      paths.push({ targetId, nodeIds, nodeNames, length: nodeIds.length - 1, pathString: nodeNames.join(' → ') });
    }
  }
  return paths;
}

module.exports = {
  findPathsBetween,
  generateImpactPaths
};
