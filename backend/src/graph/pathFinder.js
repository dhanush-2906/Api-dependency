/**
 * Impact Path Finder.
 * Computes human-readable and structured paths from root to reachable downstream targets.
 */

/**
 * Finds all simple directed paths from startId to targetId (up to maxPaths)
 */
function findPathsBetween(graph, startId, targetId, maxPaths = 10) {
  const paths = [];

  function dfs(currentId, currentPath, visited) {
    if (paths.length >= maxPaths) return;
    if (currentId === targetId) {
      paths.push([...currentPath]);
      return;
    }

    const neighbors = graph.forwardAdjacency.get(currentId) || new Set();
    for (const neighborId of neighbors) {
      if (!visited.has(neighborId)) {
        visited.add(neighborId);
        currentPath.push(neighborId);
        dfs(neighborId, currentPath, visited);
        currentPath.pop();
        visited.delete(neighborId);
      }
    }
  }

  dfs(startId, [startId], new Set([startId]));
  return paths;
}

// Return one shortest explanation per reachable component. Enumerating every
// simple path duplicates explanations exponentially on converging branches.
function generateImpactPaths(graph, rootId) {
  if (!graph.hasComponent(rootId)) return [];
  const queue = [rootId];
  const parent = new Map([[rootId, null]]);
  const paths = [];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    for (const targetId of graph.forwardAdjacency.get(current) || []) {
      if (parent.has(targetId)) continue;
      parent.set(targetId, current);
      queue.push(targetId);
      const nodeIds = [];
      for (let id = targetId; id !== null; id = parent.get(id)) nodeIds.push(id);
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
