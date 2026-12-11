import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import Dialog from '../Dialog/Dialog';
import { accountRequest } from '../../services/api';
import { accountError } from './accountError';

const roleOptions = <><option value="viewer">Viewer</option><option value="editor">Editor</option><option value="admin">Administrator</option></>;

function MemberRow({ member, current, busy, onSave, onReset }) {
  const [role, setRole] = useState(member.role);
  const [enabled, setEnabled] = useState(member.enabled);
  return <tr>
    <td>{member.username}{member.id === current.id && ' (you)'}</td>
    <td><select aria-label={'Role for ' + member.username} value={role} onChange={event => setRole(event.target.value)}>{roleOptions}</select></td>
    <td><label className="account-checkbox"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />Enabled</label>
      {!member.activated && <small>Setup pending</small>}</td>
    <td><div className="review-actions">
      <button className="btn btn-secondary" disabled={busy || (role === member.role && enabled === member.enabled)} onClick={() => onSave(member.id, role, enabled)}>Save access</button>
      <button className="btn btn-secondary" disabled={busy || !member.enabled || current.id === member.id} onClick={() => onReset(member)}>New setup link</button>
    </div></td>
  </tr>;
}

export default function AccountPanel({ account, onClose, onAccountChange, onSignOut }) {
  const [tab, setTab] = useState('profile');
  const [members, setMembers] = useState([]);
  const [events, setEvents] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [setup, setSetup] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const admin = account.role === 'admin';

  async function run(action) {
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); } catch (err) { setError(accountError(err)); } finally { setBusy(false); }
  }

  useEffect(() => {
    if (!admin || tab === 'profile') return;
    let active = true;
    setError('');
    const load = tab === 'members' ? accountRequest('/users') : accountRequest('/audit');
    load.then(data => {
      if (!active) return;
      if (tab === 'members') setMembers(data);
      else { setEvents(data.events); setCursor(data.next); }
    }, err => { if (active) setError(accountError(err)); });
    return () => { active = false; };
  }, [admin, tab]);

  const invite = event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    return run(async () => {
      setSetup(await accountRequest('/users', 'post', data));
      setMembers(await accountRequest('/users'));
      form.reset();
    });
  };

  const resetPassword = member => {
    if (member.activated && !window.confirm('Replace the password and revoke active sessions for ' + member.username + '?')) return;
    return run(async () => {
      setSetup(await accountRequest('/users/' + member.id + '/setup', 'post', {}));
      setMembers(await accountRequest('/users'));
    });
  };

  const setupLink = setup ? new URL('/#setup=' + setup.code, window.location.href).href : '';

  return <Dialog label="Workspace account" onClose={onClose}>
    <div className="review-shell account-panel">
      <header className="review-title"><div><h2>Workspace account</h2></div>
        <button className="btn-icon" aria-label="Close account" onClick={onClose}><X /></button></header>
      <nav className="review-filters" aria-label="Account sections">
        {[['profile', 'Profile'], ...(admin ? [['members', 'Members'], ['audit', 'Audit history']] : [])].map(([id, label]) =>
          <button key={id} className="btn btn-secondary" disabled={busy} aria-pressed={tab === id} onClick={() => { setTab(id); setNotice(''); }}>{label}</button>)}
      </nav>
      {error && <p className="review-error" role="alert">{error}</p>}
      {notice && <p className="review-notice" role="status">{notice}</p>}
      {tab === 'profile' && <>
        <p>{account.username} · {account.role}</p>
        <form className="account-form" onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = Object.fromEntries(new FormData(form));
          return run(async () => {
            await accountRequest('/password', 'post', values);
            form.reset();
            setNotice('Password updated. Other sessions have been signed out.');
          });
        }}>
          <label>Current password<input type="password" name="currentPassword" autoComplete="current-password" required maxLength={128} /></label>
          <label>New password<input type="password" name="password" autoComplete="new-password" required minLength={12} maxLength={128} /></label>
          <div className="review-actions">
            <button className="btn btn-primary" disabled={busy}>Change password</button>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => run(onSignOut)}>Sign out</button>
          </div>
        </form>
      </>}
      {admin && tab === 'members' && <>
        <form className="review-grid" onSubmit={invite}>
          <label>New username<input name="username" autoComplete="off" required minLength={3} maxLength={48} /></label>
          <label>Initial role<select name="role">{roleOptions}</select></label>
          <button className="btn btn-primary" disabled={busy}>Create setup link</button>
        </form>
        {setup && <div className="review-draft">
          <label>One-time setup link for {setup.account.username}<input readOnly value={setupLink} onFocus={event => event.target.select()} /></label>
          <p>Expires {new Date(setup.expiresAt).toLocaleString()}</p>
          <button className="btn btn-secondary" onClick={() => run(async () => {
            await navigator.clipboard.writeText(setupLink);
            setNotice('Setup link copied.');
          })}>Copy setup link</button>
        </div>}
        <div className="review-table"><table><thead><tr><th>Account</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
          <tbody>{members.map(member => <MemberRow key={[member.id, member.role, member.enabled].join('/')} member={member} current={account} busy={busy}
            onSave={(id, role, enabled) => run(async () => {
              setMembers(await accountRequest('/users/' + id, 'patch', { role, enabled }));
              if (id === account.id) await onAccountChange();
              setNotice('Account access updated.');
            })} onReset={resetPassword} />)}</tbody>
        </table></div>
      </>}
      {admin && tab === 'audit' && <>
        <div className="review-table"><table><thead><tr><th>Time</th><th>Account</th><th>Action</th><th>Subject</th></tr></thead>
          <tbody>{events.map(event => <tr key={event.id}><td>{new Date(event.createdAt).toLocaleString()}</td>
            <td>{event.actor}</td><td>{event.action.replaceAll('.', ' ')}</td><td>{event.subject}</td></tr>)}</tbody>
        </table></div>
        {cursor && <button className="btn btn-secondary" disabled={busy} onClick={() => run(async () => {
          const page = await accountRequest('/audit', 'get', undefined, { before: cursor });
          setEvents([...events, ...page.events]);
          setCursor(page.next);
        })}>Load older events</button>}
      </>}
    </div>
  </Dialog>;
}
