import React from 'react';
import { evidenceLabel } from './EdgeEvidence';

export function findDependencyPath(graph, source, target) {
  if (!graph || !source || !target || source === target) return [];
  const links = new Map(graph.nodes.map(node => [node.id, []]));
  for (const edge of graph.edges) links.get(edge.source)?.push(edge);
  const parents = new Map([[source, null]]);
  const queue = [source];
  for (let index = 0; index < queue.length; index++) {
    for (const edge of links.get(queue[index]) || []) {
      if (parents.has(edge.target)) continue;
      parents.set(edge.target, edge);
      if (edge.target === target) {
        const path = [];
        for (let next = target; parents.get(next); next = parents.get(next).source) path.push(parents.get(next));
        return path.reverse();
      }
      queue.push(edge.target);
    }
  }
  return [];
}

export default function PathExplorer({ nodes, source, target, onSource, onTarget, path }) {
  const options = nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>);
  const names = new Map(nodes.map(node => [node.id, node.name]));
  const hasSelection = source && target;
  return <div className="path-explorer">
    <div className="review-grid">
      <label>Provider<select value={source} onChange={event => onSource(event.target.value)}><option value="">Select provider</option>{options}</select></label>
      <label>Consumer<select value={target} onChange={event => onTarget(event.target.value)}><option value="">Select consumer</option>{options}</select></label>
    </div>
    {hasSelection && (path.length ? (
      <details>
        <summary>{[names.get(source), ...path.map(edge => names.get(edge.target))].join(' → ')}</summary>
        <ul>{path.map(edge => <li key={JSON.stringify([edge.source, edge.target])}>{names.get(edge.source)} → {names.get(edge.target)} · {evidenceLabel(edge)}{!edge.observedOnly && ' · ' + (edge.declaredIn?.filter(Boolean).join(', ') || 'Workspace')}</li>)}</ul>
      </details>
    ) : <p role="status">{source === target ? 'Choose two different components.' : 'No directed path connects those components.'}</p>)}
  </div>;
}
