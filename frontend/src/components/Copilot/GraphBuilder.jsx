import React, { useMemo, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import commerce100 from './examples/commerce-100.txt?raw';
import commerce150 from './examples/commerce-150.txt?raw';
import DependencyGraph from '../DependencyGraph/DependencyGraph';
import { copilotGraphRequest } from '../../services/api';

const examples = [
  { nodes: 100, dependencies: 117, description: commerce100 },
  { nodes: 150, dependencies: 200, description: commerce150 }
];

export default function GraphBuilder({ onDraft }) {
  const [description, setDescription] = useState('');
  const [preview, setPreview] = useState(null);
  const [focus, setFocus] = useState('');
  const [detailLimit, setDetailLimit] = useState(100);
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
  const names = useMemo(() => new Map(graph?.nodes.map(node => [node.id, node.name]) ?? []), [graph]);
  const visibleGraph = useMemo(() => {
    if (!graph || !focus) return graph;
    const neighborhood = new Set([focus]);
    for (const { source, target } of graph.edges) {
      if (source === focus) neighborhood.add(target);
      if (target === focus) neighborhood.add(source);
    }
    return {
      nodes: graph.nodes.filter(node => neighborhood.has(node.id)),
      edges: graph.edges.filter(edge => neighborhood.has(edge.source) && neighborhood.has(edge.target))
    };
  }, [graph, focus]);
  const descriptionTooLarge = new TextEncoder().encode(description).byteLength > 128 * 1024;


  return <div className="copilot-graph-builder">
    <form className="review-draft" onSubmit={event => {
      event.preventDefault();
      if (descriptionTooLarge) return;
      setPreview(null);
      setFocus('');
      setDetailLimit(100);
      run(async () => setPreview(await copilotGraphRequest('preview', { description })));
    }}>
      <fieldset className="copilot-examples" disabled={busy}>
        <legend>Load an example</legend>
        <div className="copilot-example-options">
          {examples.map(example => <button key={example.nodes} className="btn btn-secondary copilot-example" type="button"
            aria-label={'Load ' + example.nodes + '-node example'} aria-pressed={description === example.description}
            onClick={() => {
              if (description === example.description) return;
              setDescription(example.description);
              setPreview(null);
              setError('');
            }}>
            <strong>{example.nodes} nodes</strong>
            <span>{example.dependencies} dependencies</span>
          </button>)}
        </div>
      </fieldset>
      <label>Describe your system<textarea rows={6} value={description} onChange={event => {
        setDescription(event.target.value); setPreview(null);
      }} disabled={busy} required placeholder="Storefront is an application. Storefront calls Catalog API. Catalog API uses Primary DB or Replica DB." /></label>
      <p>Use component names and describe how they interact. When configured, Hugging Face processes descriptions of up to 5,000 characters. Longer descriptions use local extraction.</p>
      {descriptionTooLarge && <p className="review-error" role="status">Use up to 128 KiB of description text.</p>}
      <div className="review-actions">
        <button className="btn btn-primary" disabled={busy || !description.trim() || descriptionTooLarge}>{busy && !preview ? 'Building…' : 'Preview graph'}</button>
      </div>
    </form>
    {error && <p className="review-error" role="alert">{error}</p>}
    {preview && <section className="review-tool-result">
      <h3>Proposed topology</h3>
      <p>{graph.nodes.length} components · {graph.edges.length} relationships · {preview.extraction === 'model' ? 'Model-assisted extraction' : 'Local extraction'}</p>
      {preview.modelIssue && <p role="status">{preview.modelIssue} The preview uses local extraction.</p>}
      {graph.nodes.length > 80 && <label>Focus preview component<select value={focus} onChange={event => setFocus(event.target.value)}>
        <option value="">Full graph</option>
        {graph.nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>)}
      </select></label>}
      <div className="copilot-preview-map"><ReactFlowProvider>
        <DependencyGraph graphData={visibleGraph} reviewChanges={graphChanges} mode="NORMAL" layoutDirection={layout}
          onToggleLayout={() => setLayout(layout === 'LR' ? 'TB' : 'LR')} />
      </ReactFlowProvider></div>
      <details><summary>Components and relationships</summary>
        <ul>{graph.nodes.slice(0, detailLimit).map(node => <li key={node.id}>{node.name} · {node.type}</li>)}</ul>
        <ul>{graph.edges.slice(0, detailLimit).map(edge => <li key={edge.id}>{names.get(edge.source)} → {names.get(edge.target)} · {edge.requirement}</li>)}</ul>
        {detailLimit < Math.max(graph.nodes.length, graph.edges.length) &&
          <button type="button" className="btn btn-secondary" onClick={() => setDetailLimit(limit => limit + 100)}>Show more</button>}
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
