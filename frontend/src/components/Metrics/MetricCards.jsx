import React from 'react';
import { Boxes, GitBranch, Radar, Workflow, ArrowUpRight } from 'lucide-react';

export default function MetricCards({ metrics, onSelectComponent }) {
  if (!metrics) return null;
  const { mostConnectedService: hub, largestBlastRadiusCandidate: risk, criticalServiceCandidate: critical } = metrics;
  return (
    <section className="overview" aria-labelledby="overview-heading">
      <div className="overview-heading">
        <span className="topology-status"><span aria-hidden="true" /> Live topology</span>
        <h1 id="overview-heading">Topology atlas</h1>
      </div>
      <div className="overview-metrics">
        <div className="overview-card"><Boxes /><div><small>Components</small><strong>{metrics.totalComponents}</strong></div></div>
        <div className="overview-card"><Workflow /><div><small>Dependencies</small><strong>{metrics.totalDependencies}</strong></div></div>
        {[[GitBranch, 'Most connected service', hub, hub?.connections, 'links'], [Radar, 'Widest impact', risk, risk?.blastRadiusCount, 'downstream']].map(([Icon, label, component, count, unit]) =>
          component && <button className="overview-card" key={label} onClick={() => onSelectComponent(component.id)}>
            <Icon /><div><small>{label}</small><b>{component.name}</b><span>{count} {unit}</span></div><ArrowUpRight className="overview-arrow" size={15} />
          </button>)}
      </div>
      {metrics.blastRadiusRanked === false && <p className="review-muted">Select a component to simulate its blast radius in this topology.</p>}
      {critical && critical.id !== risk?.id && <button className="critical-link" onClick={() => onSelectComponent(critical.id)}>Highest impact service · {critical.name} ↗</button>}
    </section>
  );
}
