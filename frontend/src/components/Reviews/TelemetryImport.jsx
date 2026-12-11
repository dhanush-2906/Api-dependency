import React, { useState } from 'react';
import { reviewRequest } from '../../services/api';

const metrics = [
  ['received', 'Spans read'],
  ['newComponents', 'New components'],
  ['observedOnly', 'Observed-only links'],
  ['corroborated', 'Declared links observed'],
  ['declaredWithoutMatch', 'Declared links without a match in this sample']
];

export default function TelemetryImport({ versions, onSave, initialSource, canEdit }) {
  const [sourceId, setSourceId] = useState(initialSource || 'live');
  const [files, setFiles] = useState([]);
  const [name, setName] = useState('');
  const [preview, setPreview] = useState(null);
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(task) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (err) {
      setError(err.response?.data?.error || err.message);
      if (err.response?.status === 409) setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  function loadPreview(event) {
    event.preventDefault();
    setPreview(null);
    return run(async () => {
      if (files.reduce((size, file) => size + file.size, 0) > 6500000) throw new Error('Choose trace files totaling less than 6.5 MB.');
      const uploaded = await Promise.all(files.map(async file => ({ name: file.name, content: await file.text() })));
      const result = await reviewRequest('/telemetry', 'post', { sourceId, files: uploaded });
      setEntries(uploaded);
      setPreview(result);
    });
  }

  const nameFor = new Map(preview?.graph.nodes.map(node => [node.id, node.name]));
  const links = preview?.sample || [];
  const skippedPairs = preview?.summary.skipped.unmatched ?? 0;
  const skippedMetadata = preview?.summary.skipped.noServiceOrId ?? 0;

  return <section className="review-tool">
    <div className="review-tool-intro"><h3>Import OpenTelemetry traces</h3><p>Upload OTLP JSON trace exports to overlay observed calls on a topology. Both sides of the call must appear in the sample.</p></div>
    <form className="review-draft" onSubmit={loadPreview}>
      <div className="review-grid">
        <label>Baseline topology<select disabled={busy} value={sourceId} onChange={event => { setSourceId(event.target.value); setPreview(null); }}>
          <option value="live">Live workspace</option>{versions.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind}</option>)}
        </select></label>
        <label>OTLP JSON files<input required disabled={busy} type="file" accept=".json,application/json" multiple onChange={event => {
          setFiles([...event.target.files]); setPreview(null); setEntries([]);
        }} /></label>
      </div>
      <button className="btn btn-primary" disabled={busy || !files.length}>{busy ? 'Working…' : 'Preview traces'}</button>
    </form>
    {error && <p className="review-error" role="alert">{error}</p>}
    {preview && <>
      <div className="review-filters">{metrics.map(([key, label]) =>
        <div className="telemetry-stat" key={key}><strong>{preview.summary[key]}</strong><span>{label}</span></div>)}</div>
      {(skippedPairs > 0 || skippedMetadata > 0) && <p className="review-muted">{skippedPairs} unmatched receiving spans · {skippedMetadata} spans missing a valid service identity or span ID</p>}
      <div className="review-table"><table><thead><tr><th>Provider → consumer</th><th>Evidence</th><th>Calls</th><th>Last seen</th></tr></thead><tbody>
        {links.map(edge => <tr key={JSON.stringify([edge.source, edge.target])}>
          <td>{nameFor.get(edge.source)} → {nameFor.get(edge.target)}</td><td>{edge.observedOnly ? 'Observed only' : 'Declared and observed'}</td>
          <td>{edge.observed.count}</td><td>{edge.observed.lastSeen ? new Date(edge.observed.lastSeen).toLocaleString() : 'Unavailable'}</td>
        </tr>)}
      </tbody></table></div>
      {canEdit && <div className="review-create">
        <label>Snapshot name<input value={name} maxLength={120} onChange={event => setName(event.target.value)} placeholder="e.g. Checkout traces" /></label>
        <button className="btn btn-secondary" disabled={busy || !name.trim()} onClick={() => run(async () => {
          const version = await reviewRequest('/telemetry', 'post', { sourceId, files: entries, name, revision: preview.revision });
          await onSave(sourceId, version);
        })}>Save trace snapshot</button>
      </div>}
    </>}
  </section>;
}
