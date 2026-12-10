import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { X } from 'lucide-react';
import '@fontsource-variable/manrope';
import { api } from './api.js';
import { BrandIcon, Workspace } from './workspace.jsx';
import './style.css';

function AuthDialog({ initialMode, onClose, onSuccess }) {
  const dialog = useRef(null);
  const [mode, setMode] = useState(initialMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const signingUp = mode === 'signup';

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    const fields = new FormData(event.currentTarget);
    try {
      const { user } = await api(`/api/auth/${mode}`, { body: Object.fromEntries(fields) });
      onSuccess(user);
    } catch (error) {
      setError(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="auth-dialog" aria-labelledby="auth-title" onCancel={event => {
      event.preventDefault();
      if (!busy) onClose();
    }}>
      <button className="icon-button auth-close" aria-label="Close" onClick={onClose} disabled={busy}><X size={19} /></button>
      <BrandIcon />
      <h2 id="auth-title">{signingUp ? 'Create your account' : 'Welcome back'}</h2>
      <p>{signingUp ? 'Sign up to chat and save your conversations.' : 'Sign in to pick up where you left off.'}</p>
      <form onSubmit={submit}>
        <label htmlFor="account-email">Email</label>
        <input id="account-email" name="email" type="email" autoComplete="email" placeholder="you@example.com" maxLength={254} required autoFocus />
        <label htmlFor="account-password">Password</label>
        <input id="account-password" name="password" type="password"
          autoComplete={signingUp ? 'new-password' : 'current-password'}
          placeholder={signingUp ? 'Choose a password' : 'Your password'} minLength={8} maxLength={128}
          pattern={signingUp ? String.raw`(?=.*\p{Lu})(?=.*\p{Ll}).*` : undefined}
          aria-describedby={signingUp ? 'password-rules' : undefined} required />
        {signingUp && <p id="password-rules" className="password-rules">8–128 characters with at least one uppercase and one lowercase letter.</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="button button-primary auth-submit" type="submit" disabled={busy}>
          {busy ? (signingUp ? 'Creating account…' : 'Signing in…') : (signingUp ? 'Sign up' : 'Sign in')}
        </button>
      </form>
      <p className="auth-switch">
        {signingUp ? 'Already have an account?' : 'New to Playground?'}{' '}
        <button type="button" disabled={busy} onClick={() => {
          setMode(signingUp ? 'signin' : 'signup');
          setError('');
        }}>{signingUp ? 'Sign in' : 'Sign up'}</button>
      </p>
    </dialog>
  );
}

function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState('');
  const [authMode, setAuthMode] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    api('/api/auth/session', { signal: controller.signal }).then(({ user }) => {
      if (!controller.signal.aborted) setUser(user);
    }).catch(error => {
      if (!controller.signal.aborted) setError(error.message);
    }).finally(() => {
      if (!controller.signal.aborted) setChecking(false);
    });
    return () => controller.abort();
  }, []);

  async function signOut() {
    try {
      await api('/api/auth/signout', { body: {} });
      const url = new URL(window.location.href);
      url.searchParams.delete('chat');
      window.history.replaceState(null, '', url);
      setError('');
      setUser(null);
    } catch (error) {
      setError(error.message);
    }
  }

  return <>
    <Workspace key={user?.id ?? 'guest'} user={user} checking={checking} accountError={error}
      onAuth={setAuthMode} onSignOut={signOut} />
    {authMode && <AuthDialog initialMode={authMode} onClose={() => setAuthMode(null)} onSuccess={user => {
      setUser(user);
      setError('');
      setAuthMode(null);
    }} />}
  </>;
}

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
