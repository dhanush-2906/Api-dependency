import React, { useEffect, useRef, useState } from 'react';
import { Activity } from 'lucide-react';
import { accountError } from './accountError';
import App from '../../App';
import { accountRequest } from '../../services/api';

export default function AccountGate() {
  const [setupCode, setSetupCode] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('setup') || '');
  const [session, setSession] = useState(null);
  const sessionRequest = useRef(0);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const request = ++sessionRequest.current;
    try {
      const current = await accountRequest('/session');
      if (request !== sessionRequest.current) return;
      setSession(current);
      setLoadError('');
    } catch (err) {
      if (request === sessionRequest.current) setLoadError(accountError(err));
    }
  }

  useEffect(() => {
    if (setupCode) {
      const url = new URL(window.location.href);
      url.hash = '';
      window.history.replaceState(null, '', url);
    }
  }, [setupCode]);

  useEffect(() => {
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('workspace-access-changed', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('workspace-access-changed', refresh);
    };
  }, []);

  const firstAdmin = session?.mode === 'setup';
  const activate = Boolean(setupCode);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const values = Object.fromEntries(new FormData(event.currentTarget));
      const account = await accountRequest(activate ? '/activate' : firstAdmin ? '/bootstrap' : '/login', 'post', {
        ...values, ...(activate ? { code: setupCode } : {})
      });
      sessionRequest.current++;
      setSession({ mode: 'accounts', account });
      setLoadError('');
      setSetupCode('');
    } catch (err) {
      setError(accountError(err));
      if (err.response?.status === 409) await refresh();
    } finally {
      setBusy(false);
    }
  }

  if (session?.account && !activate) {
    return <App key={session.account.id + '/' + session.account.role} account={session.account}
      onAccountChange={refresh} onSignOut={async () => {
        await accountRequest('/logout', 'post', {});
        setError('');
        sessionRequest.current++;
        setSession({ mode: 'accounts', account: null });
        setLoadError('');
      }} />;
  }

  const heading = activate ? 'Set up your account' : firstAdmin ? 'Create the first administrator' : 'Sign in to your workspace';
  return <main className="account-page">
    <section className="account-card">
      <div className="workspace-brand"><Activity aria-hidden="true" />Dependency Intelligence</div>
      {loadError && <><p className="review-error" role="alert">{loadError}</p><button className="btn btn-secondary" onClick={refresh}>Retry</button></>}
      {!session && !loadError && <p role="status">Checking workspace access…</p>}
      {session?.mode === 'unconfigured' && <p className="review-error">Set a workspace setup key on the server to create the first administrator.</p>}
      {session && session.mode !== 'unconfigured' && <>
        <h1>{heading}</h1>
        {firstAdmin && !activate && <p>Use the setup key configured for this workspace. After setup, people sign in with their own accounts.</p>}
        <form className="account-form" onSubmit={submit}>
          {firstAdmin && !activate && <label>Workspace setup key<input type="password" autoComplete="off" name="setupKey" required /></label>}
          {!activate && <label>Username<input name="username" autoComplete="username" spellCheck={false} autoCapitalize="none" maxLength={48} required /></label>}
          <label>Password<input type="password" name="password" autoComplete={activate || firstAdmin ? 'new-password' : 'current-password'} required
            minLength={activate || firstAdmin ? 12 : undefined} maxLength={128} /></label>
          {(activate || firstAdmin) && <p>Use at least 12 characters.</p>}
          {error && <p role="alert" className="review-error">{error}</p>}
          <button disabled={busy} className="btn btn-primary">{busy ? 'Working…' : activate ? 'Set password and sign in' : firstAdmin ? 'Create administrator' : 'Sign in'}</button>
          {activate && <button className="btn btn-secondary" type="button" onClick={() => { setSetupCode(''); setError(''); }}>Return to sign-in</button>}
        </form>
      </>}
    </section>
  </main>;
}
