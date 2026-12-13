import React, { useState } from 'react';
import { ArrowDownRight, ArrowUpLeft, ArrowRight, Edit3, GitPullRequest, Layers, LoaderCircle, ScanSearch, ShieldAlert, Trash2 } from 'lucide-react';

export default function ComponentDetailsPanel({ selectedDetails, components, onSimulateFailure, onAnalyzeChange, onSelectComponent, onEditComponent, onDeleteComponent, loadingImpact, loadingDetails }) {
  const [extraOutage, setExtraOutage] = useState([]);
  if (!selectedDetails) return <section className="inspector-section inspector-placeholder">
    <ScanSearch size={24} aria-hidden="true" />
    <h2 className="panel-heading">Component inspector</h2>
    {loadingDetails ? <p role="status">Loading component details…</p> : <p>Select a component to see its dependencies.</p>}
  </section>;
  const { component, directDownstream, directUpstream, totalDownstreamCount, totalUpstreamCount } = selectedDetails;

  const ownership = component.metadata?.ownership;

  return (
    <section className="component-profile" key={component.id} aria-label="Component inspector">
      <div className="profile-type" data-type={component.type.toLowerCase()}><Layers size={14}/>{component.type === 'SERVICE' ? 'API service' : component.type.toLowerCase()}</div>
      <h2 className="inspector-title">{component.name}</h2>
      <div className="profile-subtitle">{component.isUserCreated ? 'Custom component' : component.sourceFile || 'Inferred from dependencies'}</div>
      {ownership?.owner && <p className="profile-subtitle">Owner · {ownership.owner}</p>}
      {ownership?.tests && <p className="profile-subtitle">Test suite · {ownership.tests}</p>}
      {(ownership?.repository || ownership?.runbook) && <div className="profile-links">
        {ownership.repository && <a href={ownership.repository} target="_blank" rel="noreferrer">Repository ↗</a>}
        {ownership.runbook && <a href={ownership.runbook} target="_blank" rel="noreferrer">Runbook ↗</a>}
      </div>}
      <div className="reach-pair">
        <div><small><ArrowUpLeft size={14}/> Upstream</small><strong>{totalUpstreamCount}</strong><span>{directUpstream.length} direct</span></div>
        <div><small><ArrowDownRight size={14}/> Downstream</small><strong>{totalDownstreamCount}</strong><span>{directDownstream.length} direct</span></div>
      </div>
      <button className="inspect-action primary" disabled={loadingImpact} onClick={() => onSimulateFailure(component.id)}><ShieldAlert size={17}/>Simulate outage<ArrowRight size={15}/></button>
      <button className="inspect-action" disabled={loadingImpact} onClick={() => onAnalyzeChange(component.id)}><GitPullRequest size={17}/>Analyze change impact<ArrowRight size={15}/></button>
      {components?.length > 1 && <details className="multi-outage">
        <summary>Simulate simultaneous outages</summary>
        <label>Additional components<select multiple value={extraOutage.filter(id => id !== component.id)}
          onChange={event => setExtraOutage([...event.target.selectedOptions].map(option => option.value))}>
          {components.filter(item => item.id !== component.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <button className="btn btn-secondary" disabled={loadingImpact || !extraOutage.some(id => id !== component.id)} onClick={() =>
          onSimulateFailure([...new Set([component.id, ...extraOutage])])}>Run combined outage</button>
      </details>}
      {loadingImpact && <p className="analysis-progress" role="status"><LoaderCircle size={14} aria-hidden="true" /> Tracing dependencies…</p>}
      {[[directUpstream, 'Direct providers'], [directDownstream, 'Direct consumers']].map(([neighbors, label]) =>
        <section className="neighbor-section" key={label}><h3>{label}<span>{neighbors.length}</span></h3>
          {neighbors.length ? neighbors.map(node => <button key={node.id} onClick={() => onSelectComponent(node.id)}>{node.name}<ArrowRight size={13}/></button>) : <p>None in this graph</p>}
        </section>)}
      {onEditComponent && onDeleteComponent && <div className="profile-options">
        <button onClick={() => onEditComponent(selectedDetails)}><Edit3 size={14}/> Edit</button>
        <button onClick={() => onDeleteComponent(selectedDetails)}><Trash2 size={14}/> Delete</button>
      </div>}
    </section>
  );
}
