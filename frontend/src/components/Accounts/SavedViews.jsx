import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import Dialog from '../Dialog/Dialog';
import { accountRequest } from '../../services/api';
import { accountError } from './accountError';

export default function SavedViews({ onClose, settings, onLoad }) {
  const [views, setViews] = useState([]);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    accountRequest('/views').then(items => { if (active) setViews(items); },
      err => { if (active) setError(accountError(err)); });
    return () => { active = false; };
  }, []);

  async function update(action) {
    setBusy(true);
    setError('');
    try { setViews(await action()); } catch (err) { setError(accountError(err)); } finally { setBusy(false); }
  }

  return <Dialog label="Saved views" onClose={onClose}>
    <div className="review-shell account-panel">
      <header className="review-title"><h2>Saved views</h2><button className="btn-icon" aria-label="Close saved views" onClick={onClose}><X /></button></header>
      <form className="review-grid" onSubmit={event => {
        event.preventDefault();
        update(async () => {
          const result = await accountRequest('/views', 'post', { name, settings });
          setName('');
          return result;
        });
      }}>
        <label>View name<input value={name} onChange={event => setName(event.target.value)} maxLength={80} required /></label>
        <button className="btn btn-primary" disabled={busy || !name.trim()}>Save current view</button>
      </form>
      {error && <p role="alert" className="review-error">{error}</p>}
      <ul className="saved-view-list">{views.map(view => <li key={view.id}>
        <button className="btn btn-secondary" onClick={() => onLoad(view.settings)}>{view.name}</button>
        <button className="btn btn-secondary" disabled={busy} aria-label={'Remove saved view ' + view.name} onClick={() => {
          if (window.confirm('Remove the saved view “' + view.name + '”?')) update(() => accountRequest('/views/' + view.id, 'delete'));
        }}>Remove</button>
      </li>)}</ul>
    </div>
  </Dialog>;
}
