import React, { useMemo, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import DependencyGraph from '../DependencyGraph/DependencyGraph';
import { evidenceLabel } from '../DependencyGraph/EdgeEvidence';
import { usesOverviewLayout } from '../../utils/layout';

const pageSize = 100;

function ExposureDetail({ application, findings, findingCount }) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{application.name} <span>{application.metadata?.ownership?.owner || 'Unassigned'} · {findingCount} providers</span></summary>
    {expanded && <>
      {application.metadata?.ownership?.tests && <p>Test suite · {application.metadata.ownership.tests}</p>}
      <ul>{findings.map(({ sourceId, path, changed }) => <li key={sourceId}>
        {path.map((node, i) => {
          const changedEdge = changed.some(edge => edge.source === path[i - 1]?.id && edge.target === node.id);
          return <React.Fragment key={node.id}>{i > 0 && <span className={changedEdge ? 'review-highlight' : ''} title={changedEdge ? 'Changed relationship' : undefined}> → </span>}{node.name}</React.Fragment>;
        })}
      </li>)}{findingCount > findings.length && <li>{findingCount - findings.length} additional upstream providers</li>}</ul>
    </>}
  </details>;
}

function Exposure({ title, groups }) {
  return <section className="review-exposure">
    <h3>{title} <span>{groups.length} applications</span></h3>
    {groups.length === 0 && <p>No application exposure changes in this direction.</p>}
    {[...groups].sort((a, b) => (a.application.metadata?.ownership?.owner || '').localeCompare(b.application.metadata?.ownership?.owner || ''))
      .map(group => <ExposureDetail key={group.application.id} {...group} />)}
  </section>;
}

export default function ReviewResults({ result }) {
  const [layout, setLayout] = useState('LR');
  const [view, setView] = useState(null);
  const [page, setPage] = useState(0);
  const { diff, base, proposed } = result;
  const { graph, changes } = useMemo(() => {
    const statuses = {};
    const nodes = [...proposed.graph.nodes, ...diff.removedNodes];
    for (const [list, status] of [[diff.addedNodes,'added'], [diff.removedNodes,'removed'], [diff.changedNodes.map(item => item.after),'edited']]) {
      for (const node of list) statuses[node.id] = status;
    }
    const added = new Set(diff.addedEdges.map(edge => JSON.stringify([edge.source, edge.target])));
    const policies = new Set(diff.changedPolicies.map(({ after }) => JSON.stringify([after.source, after.target])));
    const evidence = new Set(diff.changedEvidence.map(edge => JSON.stringify([edge.source, edge.target])));
    const edges = [...proposed.graph.edges, ...diff.removedEdges].map(edge => ({
      ...edge,
      id: JSON.stringify([edge.source, edge.target]),
      change: diff.removedEdges.includes(edge) ? 'removed' : added.has(JSON.stringify([edge.source, edge.target])) ? 'added' :
        policies.has(JSON.stringify([edge.source, edge.target])) ? 'policy' :
        evidence.has(JSON.stringify([edge.source, edge.target])) ? 'evidence' : undefined
    }));
    return { graph: { nodes, edges }, changes: statuses };
  }, [result]);
  const names = new Map(graph.nodes.map(node => [node.id, node.name]));
  const sources = new Map(graph.nodes.map(node => [node.id, node.sourceFile]));
  const changedEdges = graph.edges.filter(edge => edge.change);
  const cyclic = new Set(diff.introducedCycles.map(edge => JSON.stringify([edge.source, edge.target])));
  const displayedView = view || (usesOverviewLayout(graph.nodes.length, graph.edges.length) ? 'table' : 'map');
  const rows = [...Object.entries(changes).map(([id, status]) => ({ id, status })), ...changedEdges.map(edge => ({ edge }))];
  const pageCount = Math.ceil(rows.length / pageSize);
  const activePage = Math.min(page, Math.max(0, pageCount - 1));
  const start = activePage * pageSize;

  return <div className="review-results">
    <section className="review-map">
      <div className="review-result-heading"><div><h3>Topology changes</h3><p>{base.name} → {proposed.name}</p>
        <p>{Object.keys(changes).length} component changes · {changedEdges.length} relationship changes</p></div>
        <button className="btn btn-secondary" onClick={() => setView(displayedView === 'map' ? 'table' : 'map')}>{displayedView === 'map' ? 'View change table' : 'View map'}</button>
      </div>
      {displayedView === 'map' ? <>
        <div className="review-key"><span data-change="added">Added</span><span data-change="removed">Removed</span><span data-change="edited">Edited component</span><span data-change="evidence">Updated evidence</span><span data-change="policy">Dependency policy</span></div>
        <div className="review-graph"><ReactFlowProvider><DependencyGraph graphData={graph} reviewChanges={changes}
          mode="NORMAL" layoutDirection={layout} onToggleLayout={() => setLayout(layout === 'LR' ? 'TB' : 'LR')} /></ReactFlowProvider></div>
      </> : <><div className="review-table"><table>
        <thead><tr><th>Change</th><th>Component or relationship</th><th>Source</th></tr></thead>
        <tbody>
          {rows.slice(start, start + pageSize).map(({ id, status, edge }) => edge
            ? <tr key={edge.id}><td data-change={edge.change}>{({ evidence: "Updated evidence", policy: "Policy edited" }[edge.change] || edge.change)}</td>
              <td>{names.get(edge.source)} → {names.get(edge.target)}{cyclic.has(edge.id) && <strong> · New cycle</strong>}</td><td>{evidenceLabel(edge)} · {edge.requirement || "required"}{edge.fallbackGroup && " (" + edge.fallbackGroup + ")"}{edge.declaredIn?.some(Boolean) && ' · ' + edge.declaredIn.filter(Boolean).join(', ')}</td></tr>
            : <tr key={id}><td data-change={status}>{status}</td><td>{names.get(id)}</td><td>{sources.get(id) || 'Workspace'}</td></tr>)}
          {!rows.length && <tr><td colSpan={3}>No topology changes.</td></tr>}
        </tbody>
      </table></div>
        {pageCount > 1 && <nav className="review-pagination" aria-label="Topology change pages">
          <button className="btn btn-secondary" disabled={!activePage} onClick={() => setPage(activePage - 1)}>Previous</button>
          <span>{start + 1}–{Math.min(start + pageSize, rows.length)} of {rows.length}</span>
          <button className="btn btn-secondary" disabled={activePage >= pageCount - 1} onClick={() => setPage(activePage + 1)}>Next</button>
        </nav>}
      </>}
      {cyclic.size > 0 && <p className="review-cycle" role="status">{cyclic.size} added {cyclic.size === 1 ? 'relationship forms' : 'relationships form'} new dependency cycles.</p>}
    </section>
    <div className="review-findings">
      {diff.analysisWarnings?.map(message => <p className="review-cycle" key={message}>{message}</p>)}
      {diff.exposureCalculated !== false && <>
        <Exposure title="New potential exposure" groups={diff.newlyExposed} />
        <Exposure title="Removed potential exposure" groups={diff.noLongerExposed} />
      </>}
      {diff.blastRadiusChanges.length > 0 && <details className="review-exposure">
        <summary>Blast radius changes · {diff.blastRadiusChanges.length} components</summary>
        <ul>{diff.blastRadiusChanges.map(({ node, before, after }) => <li key={node.id}>{node.name} · {before} → {after} downstream</li>)}</ul>
      </details>}
      {diff.survivingRoutes.length > 0 && <details className="review-exposure">
        <summary>Remaining dependency routes</summary>
        <ul>{diff.survivingRoutes.map(({ source, target, path }) => <li key={JSON.stringify([source,target])}>{path.join(' → ')}</li>)}</ul>
      </details>}
    </div>
  </div>;
}
