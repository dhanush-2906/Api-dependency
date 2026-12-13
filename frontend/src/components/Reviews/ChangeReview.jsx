import React, { useEffect, useState } from 'react';
import { Bell, Download, GitCompareArrows, Link2, X } from 'lucide-react';
import Dialog from '../Dialog/Dialog';
import ContractReview from './ContractReview';
import TelemetryImport from './TelemetryImport';
import TopologySync from './TopologySync';
import { downloadMarkdown } from './download';
import IncidentInvestigation from "./IncidentInvestigation";
import DraftEditor from './DraftEditor';
import ReviewResults from './ReviewResults';
import { reviewRequest } from '../../services/api';

export default function ChangeReview({ initial, onClose, onApply, canEdit, canRequestReview }) {
  const [tool, setTool] = useState("topology");
  const [versions, setVersions] = useState([]);
  const [base, setBase] = useState(initial.base);
  const [proposed, setProposed] = useState(initial.proposed);
  const [name, setName] = useState('');
  const [manifestType, setManifestType] = useState('architecture');
  const [files, setFiles] = useState([]);
  const [importOpen, setImportOpen] = useState(false);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [note, setNote] = useState('');
  const [decision, setDecision] = useState('comment');

  const recordDecision = event => {
    event.preventDefault();
    return run(async () => {
      const notes = await reviewRequest('/notes', 'post', { base, proposed, decision, note });
      setResult(previous => ({ ...previous, notes }));
      setNote('');
      setNotice('Review note saved.');
    });
  };

  const compare = async (before, after) => {
    const data = await reviewRequest('/compare', 'get', undefined, { base: before, proposed: after });
    setResult(data);
    return data;
  };

  useEffect(() => {
    let active = true;
    reviewRequest('/versions').then(data => active && setVersions(data)).catch(err => active && setError(errorText(err)));
    if (initial.base && initial.proposed) {
      reviewRequest('/compare', 'get', undefined, initial).then(data => active && setResult(data))
        .catch(err => active && setError(errorText(err)));
    }
    return () => { active = false; };
  }, [initial]);

  function errorText(err) { return err.response?.data?.error || err.message; }

  async function run(task) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await task(); } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }

  const refreshVersions = async () => setVersions(await reviewRequest('/versions'));
  const saveSnapshot = () => run(async () => {
    const saved = await reviewRequest('/snapshots', 'post', { sourceId: proposed || 'live', name });
    await refreshVersions();
    setName('');
    if (base) {
      setProposed(saved.id);
      await compare(base, saved.id);
    } else {
      setBase(saved.id);
      setProposed('live');
      await compare(saved.id, 'live');
    }
    setNotice('Snapshot saved.');
  });
  const startDraft = () => run(async () => {
    const draft = await reviewRequest('/drafts', 'post', { sourceId: base || 'live', name });
    await refreshVersions();
    setBase(draft.baseId);
    setProposed(draft.id);
    setName('');
    await compare(draft.baseId, draft.id);
  });
  const edit = editData => run(async () => {
    await reviewRequest('/drafts/' + result.proposed.id, 'patch', { revision: result.proposed.revision, edit: editData });
    await compare(base, proposed);
    setNotice('Draft updated.');
  });

  async function importFiles(save) {
    if (files.reduce((sum, file) => sum + file.size, 0) > 1500000) throw new Error('Choose a manifest set under 1.5 MB.');
    const entries = await Promise.all(files.map(async file => ({ name: file.webkitRelativePath || file.name, content: await file.text() })));
    const path = manifestType === 'kubernetes' ? '/kubernetes' : '/imports';
    if (!save) {
      const data = await reviewRequest(path, 'post', { files: entries });
      setPreview(manifestType === 'kubernetes' ? data : { graph: data });
      return;
    }
    const saved = await reviewRequest(path, 'post', { files: entries, name });
    await refreshVersions();
    setImportOpen(false);
    setPreview(null);
    setFiles([]);
    setName('');
    const before = base || 'live';
    setBase(before);
    setProposed(saved.id);
    await compare(before, saved.id);
  }

  const apply = () => run(async () => {
    if (!window.confirm('Apply “' + result.proposed.name + '” to the live workspace? The current topology will be saved as a recovery snapshot.')) return;
    await reviewRequest('/apply/' + result.proposed.id, 'post', {
      liveRevision: result.liveRevision, versionRevision: result.proposed.revision
    });
    await refreshVersions();
    await onApply();
    await compare(base, proposed);
    setNotice('Topology applied. The previous workspace is in your snapshots.');
  });

  const share = () => run(async () => {
    const url = new URL(window.location.href);
    url.searchParams.set('base', result.base.id);
    url.searchParams.set('proposed', result.proposed.id);
    await navigator.clipboard.writeText(url.href);
    setNotice('Review link copied. Workspace access is required.');
  });

  const requestTeamReview = () => run(async () => {
    const { status, recipientCount } = await reviewRequest('/requests', 'post', {
      base: result.base.id, proposed: result.proposed.id,
      baseRevision: result.base.revision, proposedRevision: result.proposed.revision
    });
    const message = {
      'requested': 'Review request sent to ' + recipientCount + (recipientCount === 1 ? ' subscriber.' : ' subscribers.'),
      'already-requested': 'This comparison already has a team review request.',
      'no-subscribers': 'No one follows the affected teams yet.'
    };
    setNotice(message[status]);
  });

  const openTraceSnapshot = async (sourceId, version) => {
    await refreshVersions();
    await compare(sourceId, version.id);
    setBase(sourceId);
    setProposed(version.id);
    setNotice('Trace snapshot saved.');
    setError('');
    setTool('topology');
  };

  const choices = <>
    <option value="">Choose a version</option><option value="live">Live workspace</option>
    {versions.map(item => <option key={item.id} value={item.id}>{item.name} · {item.kind} · {new Date(item.createdAt).toLocaleString()}</option>)}
  </>;
  const matches = result?.base.id === base && result?.proposed.id === proposed;

  return <Dialog label="Change review" onClose={onClose}>
    <div className="review-shell">
      <header className="review-title"><div><GitCompareArrows size={21} /><h2>Change review</h2></div><button className="btn-icon" aria-label="Close review" onClick={onClose}><X /></button></header>
      <nav className="review-filters" aria-label="Review tools">
        {[['topology', 'Topology'], ['contracts', 'OpenAPI'], ['telemetry', 'Telemetry'], ['sync', 'Sync'], ['incidents', 'Incidents']].map(([id, label]) =>
          <button key={id} className="btn btn-secondary" aria-pressed={tool === id} onClick={() => setTool(id)}>{label}</button>)}
      </nav>
      {tool === 'contracts' && <ContractReview versions={versions} />}
      {tool === 'telemetry' && <TelemetryImport canEdit={canEdit} versions={versions} initialSource={base} onSave={openTraceSnapshot} />}
      {tool === 'sync' && <>
        <TopologySync busy={busy} onReview={(before, after) => run(async () => {
          await refreshVersions();
          await compare(before, after);
          setBase(before);
          setProposed(after);
          setTool('topology');
        })} />
        {error && <p className="review-error" role="alert">{error}</p>}
      </>}
      {tool === 'incidents' && <IncidentInvestigation versions={versions} />}
      {tool === 'topology' && <>
      <div className="review-grid review-setup">
        <label>Baseline<select value={base} onChange={event => setBase(event.target.value)}>{choices}</select></label>
        <label>Proposed<select value={proposed} onChange={event => setProposed(event.target.value)}>{choices}</select></label>
        <button className="btn btn-primary" disabled={busy || !base || !proposed} onClick={() => run(() => compare(base, proposed))}>Compare versions</button>
      </div>
      <div className="review-create">
        {canEdit && <>
        <label>Version name<input value={name} onChange={event => setName(event.target.value)} placeholder="e.g. Checkout rollout" maxLength={120} /></label>
        <button className="btn btn-secondary" disabled={busy || !name.trim()} onClick={saveSnapshot}>Save proposed as snapshot</button>
        <button className="btn btn-secondary" disabled={busy || !name.trim()} onClick={startDraft}>Draft from baseline</button>
        </>}
        <button className="btn btn-secondary" aria-expanded={importOpen} onClick={() => setImportOpen(!importOpen)}>Import YAML</button>
      </div>
      {importOpen && <div className="review-import">
        <label>Manifest type<select value={manifestType} disabled={busy} onChange={event => {
          setManifestType(event.target.value); setPreview(null);
        }}><option value="architecture">Architecture or Backstage</option><option value="kubernetes">Kubernetes manifests</option></select></label>
        <div className="review-grid"><label>YAML files<input type="file" accept=".yaml,.yml" multiple onChange={event => { setFiles([...event.target.files]); setPreview(null); }} /></label>
          <label>Or choose a folder<input type="file" webkitdirectory="" onChange={event => {
            setFiles([...event.target.files].filter(file => /\.ya?ml$/i.test(file.name))); setPreview(null);
          }} /></label></div>
        {files.length > 0 && <p>{files.length} YAML files selected</p>}
        {preview && <div className="review-import-preview"><p>{preview.graph.nodes.length} components · {preview.graph.edges.length} relationships</p>
          <p>{preview.graph.nodes.filter(node => node.metadata.inferred || node.metadata.kubernetes?.inferred).length} inferred components</p>
          {preview.summary && <p>{preview.summary.unmatchedServices} unmatched Service selectors{preview.summary.skippedKinds.length > 0 && " · Skipped " + preview.summary.skippedKinds.join(", ")}</p>}</div>}
        <button className="btn btn-secondary" disabled={busy || !files.length} onClick={() => run(() => importFiles(false))}>Preview import</button>
        {canEdit && <button className="btn btn-secondary" disabled={busy || !preview || !name.trim()} onClick={() => run(() => importFiles(true))}>Save imported snapshot</button>}
      </div>}
      {error && <p className="review-error" role="alert">{error}</p>}
      {notice && <p className="review-notice" role="status">{notice}</p>}
      {matches && <>
        <div className="review-actions">
          <button className="btn btn-secondary" onClick={() => downloadMarkdown(result.markdown, 'dependency-change-review.md')}><Download size={15} /> Markdown report</button>
          {result.base.kind === 'snapshot' && result.proposed.kind === 'snapshot' &&
            <button className="btn btn-secondary" disabled={busy} onClick={share}><Link2 size={15} /> Copy review link</button>}
          {canRequestReview && result.proposed.kind !== 'live' && result.base.revision !== result.proposed.revision &&
            <button className="btn btn-secondary" disabled={busy} onClick={requestTeamReview}><Bell size={15} /> Request team review</button>}
          {canEdit && result.proposed.kind !== 'live' && (result.base.revision === result.liveRevision
            ? <button className="btn btn-secondary" disabled={busy} onClick={apply}>Apply to workspace</button>
            : <button className="btn btn-secondary" disabled={busy} onClick={() => run(async () => {
              setBase('live');
              await compare('live', proposed);
            })}>Review against live before applying</button>)}
        </div>
        {canEdit && result.proposed.kind === 'draft' && <DraftEditor key={result.proposed.id} version={result.proposed} onEdit={edit} busy={busy} />}
        <ReviewResults result={result} />
        {result.base.kind === 'snapshot' && result.proposed.kind === 'snapshot' &&
          <section className="review-draft">
            <h3>Review decisions</h3>
            {canEdit && <form className="review-grid" onSubmit={recordDecision}>
              <label>Decision<select value={decision} onChange={event => setDecision(event.target.value)}>
                <option value="comment">Comment</option><option value="approved">Approve</option>
                <option value="changes requested">Request changes</option>
              </select></label>
              <label>Reason<textarea required maxLength={2000} value={note} onChange={event => setNote(event.target.value)} /></label>
              <button className="btn btn-secondary" disabled={busy || !note.trim()}>Record decision</button>
            </form>}
            {result.notes.map(item => <article className="review-note" key={item.id}>
              <strong>{item.decision}</strong> <small>{item.actor && item.actor + " · "}{new Date(item.createdAt).toLocaleString()}</small><p>{item.note}</p>
            </article>)}
          </section>}
      </>}
      </>}
    </div>
  </Dialog>;
}
