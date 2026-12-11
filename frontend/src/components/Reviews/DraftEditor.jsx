import React, { useState } from 'react';

const operations = {
  addRelationship: 'Add relationship',
  editRelationship: 'Edit dependency policy',
  removeRelationship: 'Remove relationship',
  addComponent: 'Add component',
  editComponent: 'Edit component and ownership',
  removeComponent: 'Remove component'
};

export default function DraftEditor({ version, onEdit, busy }) {
  const [operation, setOperation] = useState('addRelationship');
  const [selected, setSelected] = useState('');
  const [provider, setProvider] = useState('');
  const [target, setTarget] = useState('');
  const [requirement, setRequirement] = useState('required');
  const component = version.graph.nodes.find(node => node.id === selected);
  const options = version.graph.nodes.map(node => <option key={node.id} value={node.id}>{node.name}</option>);
  const relationship = operation.endsWith('Relationship');
  const editing = operation === 'editComponent';
  const existing = version.graph.edges.find(edge => edge.source === provider && edge.target === target);
  const showPolicy = operation === 'addRelationship' || operation === 'editRelationship';
  const fields = operation === 'addComponent' || editing;

  function submit(event) {
    event.preventDefault();
    onEdit({ operation, ...Object.fromEntries(new FormData(event.currentTarget)) });
  }

  return <form className="review-draft" onSubmit={submit}>
    <h3>What-if edits</h3>
    <label>Operation<select value={operation} onChange={event => { setOperation(event.target.value); setSelected(''); setProvider(''); setTarget(''); setRequirement('required'); }}>
      {Object.entries(operations).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    {relationship && <div className="review-grid">
      <label>Provider<select required name="source" value={provider} onChange={event => { setProvider(event.target.value); setTarget(''); setRequirement('required'); }}>
        <option value="">Select component</option>{options}
      </select></label>
      <label>Consumer<select required name="target" value={target} onChange={event => {
        setTarget(event.target.value);
        const edge = version.graph.edges.find(item => item.source === provider && item.target === event.target.value);
        setRequirement(edge?.requirement || 'required');
      }}>
        <option value="">Select component</option>
        {operation !== 'addRelationship'
          ? version.graph.edges.filter(edge => edge.source === provider).map(edge =>
            <option key={edge.target} value={edge.target}>{version.graph.nodes.find(node => node.id === edge.target).name}</option>)
          : options}
      </select></label>
    </div>}
    {showPolicy && <div className="review-grid">
      <label>Dependency policy<select name="requirement" value={requirement} onChange={event => setRequirement(event.target.value)}>
        <option value="required">Required</option><option value="optional">Optional</option><option value="fallback">Fallback group</option>
      </select></label>
      {requirement === 'fallback' && <label>Fallback group name<input key={provider + target} name="fallbackGroup" required maxLength={60}
        defaultValue={existing?.fallbackGroup} placeholder="e.g. inventory-replicas" /></label>}
      {requirement === 'fallback' && <p>Assign alternative providers for this consumer to the same group.</p>}
    </div>}
    {(editing || operation === 'removeComponent') && <label>Component<select required name="id" value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">Select component</option>{options}
    </select></label>}
    {fields && (!editing || component) && <div className="review-grid" key={operation + selected}>
      <label>Name<input name="name" required maxLength={120} defaultValue={component?.name} /></label>
      <label>Type<select name="type" defaultValue={component?.type || 'SERVICE'}>
        <option>SERVICE</option><option>APPLICATION</option><option>DATABASE</option><option>EXTERNAL</option>
      </select></label>
      {[['owner', 'Owning team'], ['repository', 'Repository URL'], ['runbook', 'Runbook URL'], ['tests', 'Test suite']].map(([id, label]) =>
        <label key={id}>{label}<input name={id} type={['repository', 'runbook'].includes(id) ? 'url' : 'text'}
          maxLength={500} defaultValue={component?.metadata?.ownership?.[id]} /></label>)}
    </div>}
    <button className="btn btn-secondary" disabled={busy || (editing && !component)}>Stage edit</button>
  </form>;
}
