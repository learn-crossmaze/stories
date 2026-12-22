import { useState } from 'react';

import { EMAIL_HOSTS, type EmailHost, type EmailSettings, loadEmailSettings, saveEmailSettings, sendTestEmail } from '../../data/email';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { et } from '../../strings/email';
import { Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';

// Master control → Email (Super Admins; docs/EMAIL.md §1): the one sender of every organization's email, through
// ZeptoMail. The API key is write-only: the page learns only that one is saved (D23). Server:
// functions/src/messaging/emailSettings.ts.

// As the other forms check an address (Staff, Branches); the server checks it again.
const EMAIL_SHAPE = /^[^@\s]+@[^\s@][^\s.@]*\.[^\s@]+$/;

function SenderForm({ s, onSaved }: { s: EmailSettings; onSaved: () => void }) {
  const [f, setF] = useState({ enabled: s.enabled, fromName: s.fromName ?? 'StoryMaze', fromAddress: s.fromAddress ?? '', host: s.host, apiKey: '' });
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState<boolean | null>(null);
  const keyMissing = !f.apiKey.trim() && (!s.hasApiKey || s.keyUnreadable);
  const errors = {
    fromName: f.fromName.trim() && f.fromName.trim().length <= 60 ? undefined : et.fromNameError,
    fromAddress: EMAIL_SHAPE.test(f.fromAddress.trim()) ? undefined : et.fromAddressError,
    apiKey: f.enabled && keyMissing ? et.apiKeyRequired : undefined,
  };
  const save = useSubmit(async () => {
    setTouched(true);
    setSaved(null);
    if (errors.fromName || errors.fromAddress || errors.apiKey) return;
    const result = await saveEmailSettings({ enabled: f.enabled, fromName: f.fromName.trim(), fromAddress: f.fromAddress.trim(), host: f.host, apiKey: f.apiKey.trim() });
    setF((x) => ({ ...x, apiKey: '' }));
    setTouched(false);
    setSaved(result.enabled);
    onSaved();
  });
  const shown = (field: keyof typeof errors) => (touched ? errors[field] : undefined);
  return (
    <Form onSubmit={save.submit} issues={save.issues} className="form-grid">
      <label className="check span-2">
        <input type="checkbox" name="enabled" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} aria-describedby="email-enabled-hint" /> {et.enabled}
      </label>
      <p id="email-enabled-hint" className="muted small span-2">
        {et.enabledHint}
      </p>
      <TextField label={et.fromName} name="fromName" value={f.fromName} onChange={(fromName) => setF({ ...f, fromName })} hint={et.fromNameHint} error={shown('fromName')} autoComplete="off" />
      <TextField
        label={et.fromAddress}
        name="fromAddress"
        type="email"
        value={f.fromAddress}
        onChange={(fromAddress) => setF({ ...f, fromAddress })}
        hint={et.fromAddressHint}
        error={shown('fromAddress')}
        autoComplete="off"
      />
      <SelectField<EmailHost>
        label={et.host}
        name="host"
        value={f.host}
        onChange={(host) => setF({ ...f, host })}
        hint={et.hostHint}
        options={EMAIL_HOSTS.map((h) => ({ value: h, label: et.hosts[h] }))}
      />
      <TextField
        label={et.apiKey}
        name="apiKey"
        type="password"
        value={f.apiKey}
        onChange={(apiKey) => setF({ ...f, apiKey })}
        hint={s.hasApiKey && !s.keyUnreadable ? et.apiKeySaved : et.apiKeyHint}
        error={shown('apiKey')}
        autoComplete="new-password"
      />
      <div className="span-2">
        <FormError error={save.error} />
        {saved !== null && <Notice tone="ok">{et.saved(saved)}</Notice>}
        <button type="submit" className="btn btn-filled" disabled={save.busy}>
          {save.busy ? t.saving : et.save}
        </button>
      </div>
    </Form>
  );
}

function TestEmail({ s }: { s: EmailSettings }) {
  const [to, setTo] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  // It reaches the email service: one at a time, never twice for a double click.
  const test = useAction();
  const ready = !!s.fromAddress && s.hasApiKey && !s.keyUnreadable;
  const run = () => {
    setSent(null);
    return test.run(async () => {
      const result = await sendTestEmail(to.trim() || null);
      setSent(s.provider === 'log' ? et.testLogged(result.sentTo) : et.testSent(result.sentTo));
    });
  };
  return (
    <section className="card" aria-labelledby="email-test">
      <h2 id="email-test">{et.testHeading}</h2>
      <p className="muted">{ready ? et.testIntro : et.saveFirst}</p>
      <div className="row">
        <TextField label={et.testTo} type="email" value={to} onChange={setTo} hint={et.testToHint} autoComplete="off" />
        <button type="button" className="btn btn-outlined" disabled={!ready || test.busy} onClick={() => void run()}>
          {test.busy ? t.loading : et.testSend}
        </button>
      </div>
      {sent && <Notice tone="ok">{sent}</Notice>}
      {test.error && <Notice tone="error">{test.error}</Notice>}
    </section>
  );
}

export function EmailPage() {
  const data = useAsync(() => loadEmailSettings(), []);
  const s = data.data;
  return (
    <>
      <header className="page-header">
        <PageTitle>{et.emailTitle}</PageTitle>
        <p className="muted">{et.emailIntro}</p>
      </header>
      {data.loading ? (
        <SkeletonRows />
      ) : data.error || !s ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : (
        <>
          {s.provider === 'log' && <p className="muted">{et.emailLogOnly}</p>}
          {s.keyUnreadable && <Notice tone="warn">{et.emailKeyUnreadable}</Notice>}
          <section className="card" aria-labelledby="email-sender">
            <h2 id="email-sender">{et.settingsHeading}</h2>
            <p>{!s.fromAddress || !s.hasApiKey ? et.statusNotSetUp : s.enabled ? et.statusOn : et.statusOff}</p>
            <SenderForm s={s} onSaved={data.reload} />
          </section>
          <TestEmail s={s} />
        </>
      )}
    </>
  );
}
