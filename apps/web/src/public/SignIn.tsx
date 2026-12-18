import { cloneElement, type FormEvent, type InputHTMLAttributes, type ReactElement, useEffect, useId, useState } from 'react';

import { useLocation } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { AuthFailure } from '../auth/models';
import type { AuthRepository } from '../auth/repository';
import { clearSessionEnded, forgetKeep, rememberKeep, SESSION_LIMITS, sessionEnded } from '../auth/session';
import { env } from '../config/env';
import { authErrorMessage, t } from '../strings';
import { reportError } from '../shared/reportError';
import { Icon } from '../shared/ui';

const keptLimit = t.nDays(SESSION_LIMITS.keptDays);
const notKeptLimit = t.nHours(SESSION_LIMITS.notKeptHours);

const emailPattern = /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/;

type Errors = Partial<Record<'name' | 'email' | 'password', string>>;

/**
 * `staff` (the staff app) offers staff single sign-on with Zoho Mail and "Keep me signed in" (untick on a shared
 * counter computer: the sign-in ends with the browser, and after 12 hours at most; auth/session.ts); it also says
 * when the last session ended because it had lasted its longest. The member area (website /account) has neither,
 * and instead links back to the website.
 */
export function SignInPage({ staff = true, websiteUrl }: { staff?: boolean; websiteUrl?: string } = {}) {
  const { repo } = useAuth();
  // "Become a member" on the website opens straight on the create-account form.
  const { search } = useLocation();
  const [creating, setCreating] = useState(() => new URLSearchParams(search).get('create') === '1');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [keep, setKeep] = useState(true);
  const keepHintId = useId();
  // Signed out because the session had lasted its longest: said once, here, then forgotten.
  const [ended] = useState(() => (staff ? sessionEnded() : null));
  useEffect(() => {
    if (ended) clearSessionEnded();
  }, [ended]);

  async function run(action: (r: AuthRepository) => Promise<boolean | void>): Promise<boolean> {
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      // `true` means a waiting Zoho sign-in was linked to this account (it stays on screen only until the app opens).
      if ((await action(repo)) === true) setNotice(t.zohoLinked);
      return true;
    } catch (e) {
      if (!(e instanceof AuthFailure)) console.error(e);
      const failure = e instanceof AuthFailure ? e : new AuthFailure('unknown');
      // Show the raw code for unexpected errors so users can report something actionable.
      const suffix = failure.code === 'unknown' && failure.firebaseCode ? ` (${failure.firebaseCode})` : '';
      setError(authErrorMessage[failure.code] + suffix);
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  /**
   * A sign-in (not a password reset). Staff: "Keep me signed in" is applied first, without waiting for it, so a
   * sign-in window still opens straight from the click (Firebase applies it before the sign-in it precedes). When no
   * sign-in comes of it, the choice is forgotten, so it can't be taken for a later one.
   */
  function signIn(action: (r: AuthRepository) => Promise<boolean | void>) {
    return run(async (r) => {
      if (!staff) return action(r);
      rememberKeep(keep);
      r.keepSignedIn(keep).catch((e: unknown) => reportError(e, 'auth', { keep }));
      try {
        return await action(r);
      } catch (e) {
        if ((await r.signedInAt().catch(() => null)) === null) forgetKeep(keep);
        throw e;
      }
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errors: Errors = {};
    if (creating && !name.trim()) errors.name = t.validationName;
    if (!emailPattern.test(email.trim())) errors.email = t.validationEmail;
    if (password.length < 8) errors.password = t.validationPassword;
    setFieldErrors(errors);
    if (Object.keys(errors).length) return;
    await signIn((r) => (creating ? r.createAccount(name, email, password) : r.signInWithEmail(email, password)));
  }

  async function resetPassword() {
    const trimmed = email.trim();
    if (!emailPattern.test(trimmed)) {
      setFieldErrors({ email: t.validationEmail });
      return;
    }
    if (await run((r) => r.sendPasswordReset(trimmed))) setNotice(t.resetEmailSent(trimmed));
  }

  return (
    <main className="sign-in">
      <aside className="editorial">
        <Icon name="book" />
        <p className="editorial-title">
          Subscribe once.
          <br />
          Borrow within your plan.
          <br />
          Exchange as often as you like.
        </p>
        <p>Pick up at your library or get books delivered home. For children, teens and adults.</p>
      </aside>

      <form className="auth-form" onSubmit={submit} noValidate>
        {websiteUrl && (
          <a className="btn btn-text align-start" href={websiteUrl}>
            ← {t.backToWebsite}
          </a>
        )}
        <p className="wordmark">{t.appTitle}</p>
        <h1>{creating ? t.createAccountTitle : t.signInTitle}</h1>
        <p className="muted">{creating ? t.createAccountSubtitle : t.signInSubtitle}</p>
        {ended && (
          <p className="session-ended" role="status">
            {t.sessionEnded(ended === 'kept' ? keptLimit : notKeptLimit)}
          </p>
        )}

        {creating && (
          <Field label={t.fullNameLabel} error={fieldErrors.name}>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </Field>
        )}
        <Field label={t.emailLabel} error={fieldErrors.email}>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </Field>
        <Field label={t.passwordLabel} error={fieldErrors.password}>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={creating ? 'new-password' : 'current-password'}
          />
        </Field>

        {staff && (
          <div className="keep-signed-in">
            <label className="check">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} aria-describedby={keepHintId} />
              {t.keepSignedIn}
            </label>
            <p id={keepHintId} className="keep-signed-in-hint">
              {t.keepSignedInHint(keptLimit, notKeptLimit)}
            </p>
          </div>
        )}

        {!creating && (
          <button type="button" className="btn btn-text align-end" disabled={submitting} onClick={resetPassword}>
            {t.forgotPassword}
          </button>
        )}

        <p className="form-error" role="alert">
          {error}
        </p>
        <p className="form-notice" role="status">
          {notice}
        </p>

        <button type="submit" className="btn btn-filled" disabled={submitting}>
          {submitting ? t.loading : creating ? t.createAccountButton : t.signInButton}
        </button>

        <div className="divider">
          <span>{t.orDivider}</span>
        </div>

        <button
          type="button"
          className="btn btn-outlined"
          disabled={submitting}
          onClick={() => signIn((r) => r.signInWithGoogle())}
        >
          {t.continueWithGoogle}
        </button>
        {staff && env.zohoSignIn && !creating && (
          <button type="button" className="btn btn-outlined" disabled={submitting} onClick={() => signIn((r) => r.signInWithZoho())}>
            {t.continueWithZoho}
          </button>
        )}
        <button
          type="button"
          className="btn btn-text"
          disabled={submitting}
          onClick={() => {
            setCreating(!creating);
            setError(null);
            setFieldErrors({});
          }}
        >
          {creating ? t.haveAccountButton : t.createAccountButton}
        </button>
      </form>
    </main>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactElement<InputHTMLAttributes<HTMLInputElement>> }) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id, 'aria-invalid': !!error, 'aria-describedby': error ? errorId : undefined })}
      {error && (
        <span id={errorId} className="field-error">
          {error}
        </span>
      )}
    </div>
  );
}
