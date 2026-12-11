import React, { useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import DependencyGraph from '../DependencyGraph/DependencyGraph';
import { copilotGraphRequest } from '../../services/api';

export default function GraphBuilder({ onDraft }) {
  const [description, setDescription] = useState('');
  const [preview, setPreview] = useState(null);
  const [layout, setLayout] = useState('LR');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action) {
    setBusy(true);
    setError('');
    try { await action(); } catch (err) { setError(err.response?.data?.error || err.message); } finally { setBusy(false); }
  }
  const graph = preview?.graph;
  const names = new Map(graph?.nodes.map(node => [node.id, node.name]) ?? []);

  return <div className="copilot-graph-builder">
    <form className="review-draft" onSubmit={event => {
      event.preventDefault();
      setPreview(null);
      run(async () => setPreview(await copilotGraphRequest('preview', { description })));
    }}>
      <label>Describe your system<textarea rows={6} maxLength={5000} value={description} onChange={event => {
        setDescription(event.target.value); setPreview(null);
      }} disabled={busy} required placeholder="Storefront is an application. Storefront calls Catalog API. Catalog API uses Primary DB or Replica DB." /></label>
      <p>Use component names and describe how they interact. When a model is configured, the description is sent to Hugging Face for extraction.</p>
      <button className="btn btn-primary" disabled={busy || !description.trim()}>{busy && !preview ? 'Building…' : 'Preview graph'}</button>
    </form>
    {error && <p className="review-error" role="alert">{error}</p>}
    {preview && <section className="review-tool-result">
      <h3>Proposed topology</h3>
      <p>{graph.nodes.length} components · {graph.edges.length} relationships · {preview.extraction === 'model' ? 'Model-assisted extraction' : 'Local extraction'}</p>
      {preview.modelIssue && <p role="status">{preview.modelIssue} The preview uses local extraction.</p>}
      <div className="copilot-preview-map"><ReactFlowProvider>
        <DependencyGraph graphData={graph} reviewChanges={graphChanges} mode="NORMAL" layoutDirection={layout}
          onToggleLayout={() => setLayout(layout === 'LR' ? 'TB' : 'LR')} />
      </ReactFlowProvider></div>
      <details><summary>Components and relationships</summary>
        <ul>{graph.nodes.map(node => <li key={node.id}>{node.name} · {node.type}</li>)}</ul>
        <ul>{graph.edges.map(edge => <li key={edge.id}>{names.get(edge.source)} → {names.get(edge.target)} · {edge.requirement}</li>)}</ul>
      </details>
      {preview.evidence?.length > 0 && <details><summary>Review supporting quotes</summary>
        <ul>{preview.evidence.map(item => <li key={item.source + '/' + item.target}>
          {names.get(item.source)} → {names.get(item.target)} · “{item.quote}”
        </li>)}</ul>
      </details>}
      {preview.questions.length > 0 && <details open><summary>Review these details ({preview.questions.length})</summary>
        <ul>{preview.questions.map((question, index) => <li key={index}>{question}</li>)}</ul>
      </details>}
      <form className="review-draft" onSubmit={event => {
        event.preventDefault();
        run(async () => onDraft(await copilotGraphRequest('draft', { id: preview.id, name })));
      }}>
        <label>Draft name<input maxLength={120} required value={name} onChange={event => setName(event.target.value)} /></label>
        <button className="btn btn-secondary" disabled={busy || !name.trim()}>Save and review draft</button>
      </form>
    </section>}
  </div>;
}

const graphChanges = {};
