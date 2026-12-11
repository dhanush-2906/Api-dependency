import dagre from '@dagrejs/dagre';

const nodeWidth = 180;
const nodeHeight = 100;

export const usesOverviewLayout = (nodeCount, edgeCount) => nodeCount > 250 || edgeCount > 750;

function overviewGrid(nodes, direction) {
  const columns = Math.ceil(Math.sqrt(nodes.length * 1.4));
  return nodes.map((node, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      ...node,
      position: direction === 'LR'
        ? { x: column * (nodeWidth + 44), y: row * (nodeHeight + 30) }
        : { x: row * (nodeWidth + 44), y: column * (nodeHeight + 30) }
    };
  });
}

/**
 * Computes hierarchical layout using Dagre.
 * @param {Array} nodes 
 * @param {Array} edges 
 * @param {string} direction 'LR' (Left-to-Right) or 'TB' (Top-to-Bottom)
 */
export const getLayoutedElements = (nodes, edges, direction = 'LR') => {
  if (usesOverviewLayout(nodes.length, edges.length)) {
    return { nodes: overviewGrid(nodes, direction), edges };
  }
  const dagreGraph = new dagre.graphlib.Graph();
  dagreGraph.setDefaultEdgeLabel(() => ({}));

  dagreGraph.setGraph({
    rankdir: direction,
    nodesep: 22,
    ranksep: 42,
    align: 'DL'
  });

  nodes.forEach((node) => {
    dagreGraph.setNode(node.id, { width: nodeWidth, height: nodeHeight });
  });

  edges.forEach((edge) => {
    dagreGraph.setEdge(edge.source, edge.target);
  });

  dagre.layout(dagreGraph);

  const layoutedNodes = nodes.map((node) => {
    const nodeWithPosition = dagreGraph.node(node.id);
    return {
      ...node,
      targetPosition: direction === 'LR' ? 'left' : 'top',
      sourcePosition: direction === 'LR' ? 'right' : 'bottom',
      position: {
        x: nodeWithPosition.x - nodeWidth / 2,
        y: nodeWithPosition.y - nodeHeight / 2
      }
    };
  });

  return { nodes: layoutedNodes, edges };
};
