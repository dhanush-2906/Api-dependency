import React, { useEffect, useState } from 'react';
import { reviewRequest } from '../../services/api';

export default function IncidentInvestigation({ versions }) {
  const [source, setSource] = useState('live');
  const [nodes, setNodes] = useState([]);
  const [targets, setTargets] = useState([]);
  const [addTarget, setAddTarget] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    reviewRequest('/versions/' + encodeURIComponent(source)).then(
      version => { if (active) setNodes(version.graph.nodes); },
      err => { if (active) setError(err.response?.data?.error || 'Could not load components.'); }
    );
    return () => { active = false; };
  }, [source]);

  function changeSource(id) {
    setSource(id);
    setNodes([]);
    setTargets([]);
    setAddTarget('');
    setResult(null);
    setError('');
  }

  async function rank() {
    setBusy(true);
    setError('');
    setResult(null);
    try {
      setResult(await reviewRequest('/investigate', 'post', { sourceId: source, targets }));
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="review-tool">
    <div className="review-tool-intro"><h3>Investigate an incident</h3><p>Choose affected components to rank upstream providers by how many of them they reach, then by the shortest paths.</p></div>
    <div className="review-draft">
      <div className="review-grid">
        <label>Incident topology<select disabled={busy} value={source} onChange={event => changeSource(event.target.value)}>
          <option value="live">Live workspace</option>{versions.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind}</option>)}
        </select></label>
        <label>Affected component<select disabled={busy} value={addTarget} onChange={event => setAddTarget(event.target.value)}>
          <option value="">Select a component</option>{nodes.filter(node => !targets.includes(node.id)).map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
        </select></label>
        <button className="btn btn-secondary" disabled={busy || !addTarget || targets.length >= 20} onClick={() => {
          setTargets([...targets, addTarget]); setAddTarget(''); setResult(null);
        }}>Add affected component</button>
      </div>
      {!!targets.length && <div className="review-filters" aria-label="Affected components">{targets.map(id =>
        <button key={id} className="btn btn-secondary" disabled={busy} aria-label={'Remove ' + nodes.find(node => node.id === id)?.name} onClick={() => {
          setTargets(targets.filter(target => id !== target)); setResult(null);
        }}>{nodes.find(node => node.id === id)?.name} ×</button>)}</div>}
      <button className="btn btn-primary" disabled={busy || !targets.length} onClick={rank}>{busy ? 'Tracing…' : 'Find upstream candidates'}</button>
    </div>
    {error && <p role="alert" className="review-error">{error}</p>}
    {result && <section className="review-tool-result">
      <div><h3>Upstream candidates</h3><p className="review-muted">{result.version} · {result.targets.join(', ')}</p></div>
      <p className="review-muted">These are investigation leads based on topology. Trace errors reflect the imported sample window.</p>
      {result.totalCandidates === 0 && <p>No upstream candidates in this topology.</p>}
      {result.totalCandidates > result.candidates.length && <p>Showing the top {result.candidates.length} of {result.totalCandidates} candidates.</p>}
      {result.candidates.map(item => <details className="incident-candidate" key={item.id}>
        <summary><strong>{item.name}</strong><span>{item.reachableTargets} of {result.targets.length} affected components{item.owner && ' · ' + item.owner}</span></summary>
        {item.routes.length < item.reachableTargets && <p className="review-muted">Showing {item.routes.length} of {item.reachableTargets} routes.</p>}
        {item.routes.map(route => <div key={route.target}>
          <p>{route.path.join(' → ')}</p>
          {route.signals.map(signal => <small key={signal.provider + ' → ' + signal.consumer}>
            {signal.provider} → {signal.consumer} · {signal.errors}/{signal.count} sampled calls with errors
            {signal.lastSeen && ' · Last seen ' + new Date(signal.lastSeen).toLocaleString()}
          </small>)}
        </div>)}
      </details>)}
    </section>}
  </section>;
}
