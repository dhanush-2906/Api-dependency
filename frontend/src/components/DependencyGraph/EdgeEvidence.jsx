import React from 'react';

export function evidenceLabel(edge) {
  return edge.observedOnly ? 'Observed only' : edge.observed ? 'Declared and observed' : 'Declared';
}

export default function EdgeEvidence({ edge, source, target, onClose }) {
  const { observed } = edge;
  return <div className="graph-evidence">
    <div><strong>{source} → {target}</strong><span>{evidenceLabel(edge)}</span></div>
    <button type="button" className="btn btn-secondary" onClick={onClose}>Close evidence</button>
    {!edge.observedOnly && <p>Source · {edge.declaredIn?.filter(Boolean).join(', ') || 'Workspace'}</p>}
    <p>Dependency · {edge.requirement || "required"}{edge.fallbackGroup && " · " + edge.fallbackGroup}{edge.relationshipKind && " · " + edge.relationshipKind}</p>
    {observed && <>
      <p>{observed.count} matched {observed.count === 1 ? 'call' : 'calls'} · {observed.errors} with an error span
        {observed.averageServerMs !== null && ' · ' + observed.averageServerMs + ' ms mean server duration'}</p>
      {observed.lastSeen && <p>Last seen · <time dateTime={observed.lastSeen}>{new Date(observed.lastSeen).toLocaleString()}</time></p>}
      {observed.endpoints.length > 0 && <details>
        <summary>Observed HTTP operations</summary>
        <ul>{observed.endpoints.map(endpoint => <li key={endpoint.method + endpoint.path}>{endpoint.method} {endpoint.path} · {endpoint.count} {endpoint.count === 1 ? 'call' : 'calls'}</li>)}</ul>
        {observed.omittedEndpoints > 0 && <p>{observed.omittedEndpoints} calls on additional operations</p>}
      </details>}
    </>}
  </div>;
}
