import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { reviewRequest } from '../../services/api';
import { downloadMarkdown } from './download';

const labels = { breaking: 'Breaking', review: 'Review', notice: 'Notice' };

export default function ContractReview({ versions }) {
  const [baseline, setBaseline] = useState(null);
  const [candidate, setCandidate] = useState(null);
  const [topologyId, setTopologyId] = useState('live');
  const [nodes, setNodes] = useState([]);
  const [providerId, setProviderId] = useState('');
  const [result, setResult] = useState(null);
  const [filter, setFilter] = useState('all');
  const [error, setError] = useState('');
  const [topologyError, setTopologyError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setNodes([]);
    setTopologyError('');
    reviewRequest('/versions/' + encodeURIComponent(topologyId)).then(
      version => { if (active) setNodes(version.graph.nodes); },
      err => { if (active) setTopologyError(err.response?.data?.error || 'Could not load topology providers.'); }
    );
    return () => { active = false; };
  }, [topologyId]);

  async function compare(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setResult(null);
    try {
      if (baseline.size + candidate.size > 1300000) throw new Error('Choose contracts totaling less than 1.3 MB.');
      const [oldContent, newContent] = await Promise.all([baseline.text(), candidate.text()]);
      setResult(await reviewRequest('/contracts', 'post', {
        baseline: { name: baseline.name, content: oldContent },
        proposed: { name: candidate.name, content: newContent },
        topologyId, providerId
      }));
      setFilter('all');
    } catch (err) {
      setError(err.response?.data?.error || err.message);
    } finally {
      setBusy(false);
    }
  }

  const usage = new Map(result?.usage?.operations.map(item => [item.method + ' ' + item.path, item.observed]));
  const totals = Object.fromEntries(Object.keys(labels).map(key => [key, result?.findings.filter(item => item.severity === key).length || 0]));

  return <section className="review-tool">
    <div className="review-tool-intro"><h3>OpenAPI contract checks</h3><p>Compare two OpenAPI 3.0 or 3.1 documents. Link a provider to see observed callers for the affected operations.</p></div>
    <form className="review-draft" onSubmit={compare}>
      <div className="review-grid">
        <label>Baseline contract<input required disabled={busy} type="file" accept=".yaml,.yml,.json" onChange={event => setBaseline(event.target.files[0])} /></label>
        <label>Proposed contract<input required disabled={busy} type="file" accept=".yaml,.yml,.json" onChange={event => setCandidate(event.target.files[0])} /></label>
      </div>
      <div className="review-grid">
        <label>Topology for usage evidence<select disabled={busy} value={topologyId} onChange={event => {
          setTopologyId(event.target.value);
          setProviderId('');
        }}><option value="live">Live workspace</option>{versions.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind}</option>)}</select></label>
        <label>API provider<select disabled={busy} value={providerId} onChange={event => setProviderId(event.target.value)}>
          <option value="">Compare without usage evidence</option>{nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
        </select></label>
      </div>
      {topologyError && <p role="status">{topologyError} Contract checks remain available.</p>}
      <button className="btn btn-primary" disabled={busy || !baseline || !candidate}>{busy ? 'Comparing…' : 'Compare contracts'}</button>
    </form>
    {error && <p className="review-error" role="alert">{error}</p>}
    {result && <section className="review-tool-result">
      <div className="review-result-heading">
        <div><h3>Contract findings</h3><p>{result.baseline.version} ({result.baseline.operations} operations) → {result.proposed.version} ({result.proposed.operations} operations)</p></div>
        <button className="btn btn-secondary" onClick={() => downloadMarkdown(result.markdown, 'openapi-contract-review.md')}><Download size={14} /> Markdown report</button>
      </div>
      <div className="review-filters" aria-label="Filter contract findings">{[['all', 'All', result.findings.length], ...Object.entries(labels).map(([key, label]) => [key, label, totals[key]])].map(([key, label, count]) =>
        <button key={key} className="btn btn-secondary" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} · {count}</button>)}</div>
      {result.omitted > 0 && <p>{result.omitted} additional findings exceeded the report limit.</p>}
      {!result.findings.some(item => filter === 'all' || filter === item.severity) && <p>No findings for this selection.</p>}
      <div className="contract-findings">
        {result.findings.filter(item => filter === 'all' || filter === item.severity).map((item, index) => {
          const route = item.method + ' ' + item.path;
          const observed = usage.get(route);
          return <article key={route + index} className="contract-finding">
            <div className="finding-meta"><span data-severity={item.severity}>{labels[item.severity]}</span><code>{route}</code></div>
            <strong>{item.message}</strong>
            {item.location !== route && <small>{item.location}</small>}
            {item.testCheck && <p>{item.testCheck}</p>}
            {!!observed?.length && <p>Observed callers · {observed.map(caller => caller.name + ' (' + caller.count + (caller.count === 1 ? ' call)' : ' calls)')).join(', ')}</p>}
          </article>;
        })}
      </div>
      {result.usage && <details className="review-exposure"><summary>Topology review candidates · {result.usage.provider.name} · {result.usage.version}</summary>
        <p>Service relationships can suggest reviewers even when the trace sample contains no matching endpoint calls.</p>
        {result.usage.candidates.length ? <ul>{result.usage.candidates.map(caller => <li key={caller.id}>{caller.name}{caller.owner && ' · ' + caller.owner}</li>)}</ul>
          : <p>No downstream consumers in this topology.</p>}
      </details>}
      {result.warnings.length > 0 && <details className="review-exposure">
        <summary>Manual coverage checks · {result.warnings.length + result.omittedWarnings}</summary>
        <ul>{result.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
      </details>}
    </section>}
  </section>;
}
