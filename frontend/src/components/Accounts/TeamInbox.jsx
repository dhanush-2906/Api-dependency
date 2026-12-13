import React, { useState } from 'react';
import { X } from 'lucide-react';
import Dialog from '../Dialog/Dialog';
import { accountRequest } from '../../services/api';
import { accountError } from './accountError';

const notificationLabels = { request: 'Review requested', 'pull-request': 'GitHub pull request', applied: 'Change applied' };

export default function TeamInbox({ inbox, owners, onUpdate, onReview, onClose }) {
  const [team, setTeam] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action) {
    setBusy(true);
    setError('');
    try { onUpdate(await action()); } catch (err) { setError(accountError(err)); } finally { setBusy(false); }
  }
  const items = inbox?.items || [];
  const subscriptions = inbox?.subscriptions || [];

  return <Dialog label="Team notifications" onClose={onClose}>
    <div className="review-shell account-panel">
      <header className="review-title"><h2>Team notifications</h2><button className="btn-icon" aria-label="Close team notifications" onClick={onClose}><X /></button></header>
      <form className="review-grid" onSubmit={event => {
        event.preventDefault();
        run(async () => {
          const result = await accountRequest('/subscriptions', 'post', { team });
          setTeam('');
          return result;
        });
      }}>
        <label>Follow an owning team<input list="workspace-owning-teams" value={team} onChange={event => setTeam(event.target.value)} required maxLength={120} /></label>
        <datalist id="workspace-owning-teams">{owners.map(owner => <option key={owner} value={owner} />)}</datalist>
        <button className="btn btn-primary" disabled={busy || !team.trim()}>Follow team</button>
      </form>
      {subscriptions.length > 0 && <div className="review-filters" aria-label="Followed teams">{subscriptions.map(item =>
        <button key={item.key} aria-label={'Unfollow ' + item.label} className="btn btn-secondary" disabled={busy}
          onClick={() => run(() => accountRequest('/subscriptions/' + encodeURIComponent(item.key), 'delete'))}>{item.label} ×</button>)}</div>}
      {error && <p role="alert" className="review-error">{error}</p>}
      {items.length === 0 ? <p>Review requests, pull requests, and applied changes for teams you follow appear here.</p> : <>
        <div className="review-result-heading"><span>{inbox.unread} unread</span>
          <button className="btn btn-secondary" disabled={busy || !inbox.unread}
            onClick={() => run(() => accountRequest('/notifications/read', 'post', { through: items[0].id }))}>Mark all read</button>
        </div>
        <ul className="team-inbox-list">{items.map(item => <li key={item.id} data-unread={!item.readAt}>
          <div><span className="notification-kind" data-kind={item.kind}>{notificationLabels[item.kind]}</span>
            <strong>{item.title}</strong><p>{item.teams.join(', ')} · {item.actor} · {new Date(item.createdAt).toLocaleString()}</p></div>
          {item.pullRequestUrl
            ? <a className="btn btn-secondary" href={item.pullRequestUrl} target="_blank" rel="noreferrer">Open GitHub PR</a>
            : <button className="btn btn-secondary" onClick={() => onReview({ base: item.base, proposed: item.proposed })}>Open review</button>}
        </li>)}</ul>
      </>}
    </div>
  </Dialog>;
}
