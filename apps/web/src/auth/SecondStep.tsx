import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';

import { ApiError, errorText } from '../data/api';
import { checkStepCode, type CodeSent, sendStepCode, skipStep, stepStatus } from '../data/secondStep';
import { t } from '../strings';
import { vt } from '../strings/secondStep';

import { useAuth } from './AuthContext';

// The second sign-in step (docs/RBAC.md §4.2): someone whose roles ask for it enters a 6-digit code emailed to them
// after each sign-in (password, Google or Zoho alike) before the console or the member area opens. Until then the
// server refuses their every call and the rules their every read but their profile, so nothing else is mounted
// (nothing listens to the database before the token lets it in). While email is not set up the step is skipped, and
// the skip is recorded for this sign-in, as a code would be.

/** Shows the second sign-in step instead of `children` while this sign-in must still pass it. */
export function SecondStepGate({ children }: { children: ReactNode }) {
  const { user, stepPending } = useAuth();
  // Not before the first sign-in event and its claims: until then nobody can tell.
  if (user === undefined) return <p className="loading">{t.loading}</p>;
  return user && stepPending ? <SecondStepPage /> : <>{children}</>;
}

/** The time now, ticking every second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

const reasonOf = (e: unknown) => (e instanceof ApiError ? e.reason : null);

export function SecondStepPage() {
  const { repo, refreshClaims } = useAuth();
  /** Working out where this sign-in stands, or sending the first code; then the code form. */
  const [ready, setReady] = useState(false);
  const [sent, setSent] = useState<CodeSent | null>(null);
  const [code, setCode] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string>(vt.checking);
  const [busy, setBusy] = useState(false);
  const now = useNow(!!sent);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();

  /**
   * Asks for a code. The server answers `done` when this sign-in has passed meanwhile (another tab), and `off` when
   * email is not set up: then the step is skipped. Either way a new token, which the server has added this sign-in
   * to, lets the app open (the gate re-renders). Resolves to whether a code is on screen.
   */
  const send = useCallback(
    async (again: boolean) => {
      const out = await sendStepCode();
      if (out.state === 'off') await skipStep();
      if (out.state !== 'sent') {
        await refreshClaims();
        return false;
      }
      setSent(out);
      setNotice(again ? vt.resent(out.sentTo) : vt.sentTo(out.sentTo));
      setReady(true);
      return true;
    },
    [refreshClaims],
  );

  useEffect(() => {
    let live = true;
    const failed = (message: string) => {
      if (!live) return;
      setNotice('');
      setError(message);
      setReady(true);
    };
    // Resolves to whether a code is on screen; false once a new token was fetched instead.
    (async () => {
      const status = await stepStatus();
      if (!live) return true;
      if (status.done) {
        await refreshClaims();
        return false;
      }
      if (status.emailReady === false) {
        try {
          await skipStep();
          await refreshClaims();
          return false;
        } catch (e) {
          // Email was set up a moment ago: a code it is.
          if (reasonOf(e) !== 'SECOND_STEP_ON') throw e;
        }
      }
      if (status.code) {
        setSent(status.code);
        setNotice(vt.sentTo(status.code.sentTo));
        setReady(true);
        return true;
      }
      setNotice(vt.sending);
      return send(false);
    })().then(
      // Still here after the new token (it doesn't let this sign-in in yet): the form offers to send a code again.
      (shown) => {
        if (!shown) failed(vt.failed);
      },
      (e: unknown) => failed(errorText(e, vt.failed)),
    );
    return () => {
      live = false;
    };
  }, [refreshClaims, send]);

  useEffect(() => {
    if (ready) input.current?.focus();
  }, [ready]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const digits = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(digits)) {
      setFieldError(vt.codeInvalid);
      input.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setFieldError(null);
    try {
      const out = await checkStepCode(digits);
      if (out.done) {
        await refreshClaims();
        return;
      }
      setCode('');
      setFieldError(out.triesLeft > 0 ? vt.wrongCode(out.triesLeft) : vt.noTriesLeft);
      setSent((s) => s && { ...s, triesLeft: out.triesLeft });
      input.current?.focus();
    } catch (err) {
      // An expired code, one tried too often, none waiting: the server says which, in plain words, at the field.
      if (err instanceof ApiError && err.issues.length) setFieldError(err.message);
      else setError(errorText(err, vt.failed));
      input.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setBusy(true);
    setError(null);
    setFieldError(null);
    setCode('');
    try {
      await send(true);
    } catch (err) {
      setError(errorText(err, vt.failed));
    } finally {
      setBusy(false);
    }
    input.current?.focus();
  }

  const wait = sent ? Math.max(0, Math.ceil((sent.resendAt - now) / 1000)) : 0;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <main className="sign-in sign-in-single">
      <form className="auth-form" onSubmit={submit} noValidate aria-busy={!ready || busy}>
        <p className="wordmark">{t.appTitle}</p>
        <h1>{vt.title}</h1>
        <p className="muted">{vt.intro}</p>
        <p className="form-notice" role="status">
          {notice}
        </p>
        {ready && (
          <>
            <div className="field">
              <label htmlFor={id}>{vt.codeLabel}</label>
              <input
                ref={input}
                id={id}
                name="code"
                value={code}
                onChange={(e) => {
                  setFieldError(null);
                  setCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                }}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                aria-invalid={!!fieldError}
                aria-describedby={fieldError ? `${hintId} ${errorId}` : hintId}
              />
              <span id={hintId} className="field-hint">
                {vt.codeHint}
              </span>
              {fieldError && (
                <span id={errorId} className="field-error">
                  {fieldError}
                </span>
              )}
            </div>
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? vt.checkingCode : vt.submit}
            </button>
            <button type="button" className="btn btn-outlined" disabled={busy || wait > 0} onClick={() => void resend()}>
              {wait > 0 ? vt.resendIn(wait) : vt.resend}
            </button>
          </>
        )}
        <p className="form-error" role="alert">
          {error}
        </p>
        <button type="button" className="btn btn-text" onClick={() => void repo.signOut()}>
          {vt.signOut}
        </button>
      </form>
    </main>
  );
}
