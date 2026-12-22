import { useState } from 'react';

import { loadMapsSettings, type MapsSettings, saveMapsSettings, testMaps } from '../../data/maps';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { mp } from '../../strings/maps';
import { Form, FormError, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';

// Master control → Maps (Super Admins; docs/DELIVERY.md §8, D72): the one Google Maps key of the platform. Write-only:
// the page learns only that a key is saved (D23). Server: functions/src/platform/maps.ts.

function KeyForm({ s, onSaved }: { s: MapsSettings; onSaved: () => void }) {
  const [enabled, setEnabled] = useState(s.enabled);
  const [apiKey, setApiKey] = useState('');
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState<boolean | null>(null);
  const keyMissing = enabled && !apiKey.trim() && (!s.hasApiKey || s.keyUnreadable);
  const save = useSubmit(async () => {
    setTouched(true);
    setSaved(null);
    if (keyMissing) return;
    const r = await saveMapsSettings({ enabled, apiKey: apiKey.trim() });
    setApiKey('');
    setTouched(false);
    setSaved(r.enabled);
    onSaved();
  });
  return (
    <Form onSubmit={save.submit} issues={save.issues} className="form-grid">
      <label className="check span-2">
        <input type="checkbox" name="enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} aria-describedby="maps-enabled-hint" /> {mp.enabled}
      </label>
      <p id="maps-enabled-hint" className="muted small span-2">
        {mp.enabledHint}
      </p>
      <TextField
        label={mp.apiKey}
        name="apiKey"
        type="password"
        value={apiKey}
        onChange={setApiKey}
        hint={s.hasApiKey && !s.keyUnreadable ? mp.apiKeySaved : mp.apiKeyHint}
        error={touched && keyMissing ? mp.apiKeyRequired : undefined}
        autoComplete="new-password"
      />
      <div className="span-2">
        <FormError error={save.error} />
        {saved !== null && <Notice tone="ok">{mp.saved(saved)}</Notice>}
        <button type="submit" className="btn btn-filled" disabled={save.busy}>
          {save.busy ? t.saving : mp.save}
        </button>
      </div>
    </Form>
  );
}

function TryKey({ s }: { s: MapsSettings }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<string | null>(null);
  // It reaches Google: one at a time.
  const test = useAction();
  const ready = s.hasApiKey && !s.keyUnreadable;
  return (
    <section className="card" aria-labelledby="maps-test">
      <h2 id="maps-test">{mp.testHeading}</h2>
      <p className="muted">{ready ? mp.testIntro : mp.saveFirst}</p>
      <div className="row">
        <TextField label={mp.testText} value={text} onChange={setText} autoComplete="off" />
        <button
          type="button"
          className="btn btn-outlined"
          disabled={!ready || test.busy}
          onClick={() =>
            void test.run(async () => {
              setResult(null);
              const r = await testMaps(text.trim());
              setResult(r.found && r.formatted ? mp.testFound(r.formatted) : mp.testNothing);
            })
          }
        >
          {test.busy ? t.loading : mp.testSend}
        </button>
      </div>
      {result && <Notice tone="ok">{result}</Notice>}
      {test.error && <Notice tone="error">{test.error}</Notice>}
    </section>
  );
}

export function MapsPage() {
  const data = useAsync(() => loadMapsSettings(), []);
  const s = data.data;
  return (
    <>
      <header className="page-header">
        <PageTitle>{mp.title}</PageTitle>
        <p className="muted">{mp.intro}</p>
      </header>
      {data.loading ? (
        <SkeletonRows />
      ) : data.error || !s ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : (
        <>
          {s.keyUnreadable && <Notice tone="warn">{mp.keyUnreadable}</Notice>}
          <section className="card" aria-labelledby="maps-key">
            <h2 id="maps-key">{mp.heading}</h2>
            <p>{!s.hasApiKey ? mp.statusNotSetUp : s.enabled ? mp.statusOn : mp.statusOff}</p>
            <KeyForm s={s} onSaved={data.reload} />
          </section>
          <TryKey s={s} />
          <section className="card" aria-labelledby="maps-steps">
            <h2 id="maps-steps">{mp.steps}</h2>
            <ol>
              {mp.stepList.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ol>
          </section>
        </>
      )}
    </>
  );
}
