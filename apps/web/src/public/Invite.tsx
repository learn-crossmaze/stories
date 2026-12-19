import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { AuthFailure } from '../auth/models';
import { errorText } from '../data/api';
import { acceptInvite } from '../data/invites';
import { paths } from '../paths';
import { Icon } from '../shared/ui';
import { authErrorMessage, t } from '../strings';
import { inx } from '../strings/invites';

// The page an invitation's link opens (docs/RBAC.md §4.3): the person signs in with the address it was sent to, with
// Google or with a sign-in link emailed by Firebase (which brings them back here), and accepts it; the server gives
// their roles, or makes their franchise organization. Outside the console's gate: they have no role yet.

/** The address a sign-in link was sent to, kept on this device until the link comes back (Firebase's own advice). */
const LINK_EMAIL = 'stories.signInLinkEmail';
const emailPattern = /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/;

const authText = (e: unknown) => {
  const failure = e instanceof AuthFailure ? e : null;
  return failure ? authErrorMessage[failure.code] : errorText(e);
};

export function InvitePage() {
  const { repo, user, refreshClaims } = useAuth();
  const navigate = useNavigate();
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const inviteId = params.get('i') ?? '';
  const token = params.get('t') ?? '';
  // The invitation's own address (without a sign-in link's codes), to come back to and to show.
  const back = `${window.location.origin}${paths.invite}?i=${encodeURIComponent(inviteId)}&t=${encodeURIComponent(token)}`;

  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A sign-in link opened on a device that doesn't remember its address: asked for, to finish signing in.
  const [askEmail, setAskEmail] = useState(false);
  const emailId = useId();
  const started = useRef(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (e) {
      setError(authText(e));
    } finally {
      setBusy(false);
    }
  }

  async function finishLink(address: string) {
    await run(async () => {
      await repo.finishSignInLink(address, window.location.href);
      localStorage.removeItem(LINK_EMAIL);
      setAskEmail(false);
      navigate(`${paths.invite}?i=${encodeURIComponent(inviteId)}&t=${encodeURIComponent(token)}`, { replace: true });
    });
  }

  // Coming back from a sign-in link: finish signing in (once).
  useEffect(() => {
    if (started.current || !repo.isSignInLink(window.location.href)) return;
    started.current = true;
    const saved = localStorage.getItem(LINK_EMAIL);
    if (saved) void finishLink(saved);
    else setAskEmail(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo]);

  function checkedEmail(): string | null {
    const trimmed = email.trim();
    if (emailPattern.test(trimmed)) return trimmed;
    setEmailError(inx.validationEmail);
    return null;
  }

  async function sendLink(e: FormEvent) {
    e.preventDefault();
    const address = checkedEmail();
    if (!address) return;
    setEmailError(null);
    await run(async () => {
      await repo.sendSignInLink(address, back);
      localStorage.setItem(LINK_EMAIL, address);
      setNotice(inx.emailLinkSent(address));
    });
  }

  async function finishAsked(e: FormEvent) {
    e.preventDefault();
    const address = checkedEmail();
    if (!address) return;
    setEmailError(null);
    await finishLink(address);
  }

  async function accept() {
    await run(async () => {
      // A first sign-in: the profile is made before the invitation needs it.
      await repo.ensureProfile();
      const { orgName } = await acceptInvite(inviteId, token);
      await refreshClaims();
      setNotice(inx.accepted(orgName));
      navigate(paths.home, { replace: true });
    });
  }

  const emailField = (
    <div className="field">
      <label htmlFor={emailId}>{inx.emailLabel}</label>
      <input
        id={emailId}
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        autoComplete="email"
        aria-invalid={!!emailError}
        aria-describedby={emailError ? `${emailId}-error` : undefined}
      />
      {emailError && (
        <span id={`${emailId}-error`} className="field-error">
          {emailError}
        </span>
      )}
    </div>
  );

  return (
    <main className="sign-in">
      <aside className="editorial">
        <Icon name="mail" />
        <p className="editorial-title">{inx.pageTitle}</p>
      </aside>
      <div className="auth-form">
        <p className="wordmark">{t.appTitle}</p>
        <h1>{inx.pageTitle}</h1>
        {!inviteId || !token ? (
          <p className="form-error" role="alert">
            {inx.badLink}
          </p>
        ) : user === undefined ? (
          <p className="loading">{t.loading}</p>
        ) : askEmail ? (
          <form onSubmit={finishAsked} noValidate>
            <p className="muted">{inx.emailLinkAsk}</p>
            {emailField}
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? t.loading : inx.finish}
            </button>
          </form>
        ) : user ? (
          <>
            <p>{inx.signedInAs(user.email ?? '')}</p>
            {!user.emailVerified && <p className="muted">{inx.unverified}</p>}
            <button type="button" className="btn btn-filled" disabled={busy} onClick={() => void accept()}>
              {busy ? inx.accepting : inx.accept}
            </button>
            <button type="button" className="btn btn-text" disabled={busy} onClick={() => void run(() => repo.signOut())}>
              {inx.otherAccount}
            </button>
          </>
        ) : (
          <>
            <p className="muted">{inx.pageIntro}</p>
            <button type="button" className="btn btn-outlined" disabled={busy} onClick={() => void run(async () => void (await repo.signInWithGoogle()))}>
              {inx.google}
            </button>
            <div className="divider">
              <span>{inx.orDivider}</span>
            </div>
            <form onSubmit={sendLink} noValidate>
              {emailField}
              <button type="submit" className="btn btn-outlined" disabled={busy}>
                {inx.emailLink}
              </button>
            </form>
          </>
        )}
        <p className="form-error" role="alert">
          {error}
        </p>
        <p className="form-notice" role="status">
          {notice}
        </p>
      </div>
    </main>
  );
}
