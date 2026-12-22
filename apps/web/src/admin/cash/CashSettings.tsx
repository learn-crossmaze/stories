// Master Control → Cash at branch (docs/CASHBOOK.md §5): how long a branch may hold its cash, and how much, before the
// morning job reminds it and head office to hand it over to the accountant, and how often it reminds again.
// Server: functions/src/cashbook/settings.ts.
import { useState } from 'react';

import { type CashSettings, cashSettings, saveCashSettings } from '../../data/cash';
import { money } from '../../shared/format';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { PageTitle } from '../../shared/pageTitle';
import { t } from '../../strings';
import { cb } from '../../strings/cash';
import { ct } from '../../strings/control';
import { Form, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { paiseOrZero, rupeeText } from './parts';

/** A whole number from `min` to `max`, or null. */
const wholeIn = (text: string, min: number, max: number): number | null => {
  const v = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(v) && v >= min && v <= max ? v : null;
};

function SettingsForm({ orgId, settings, defaults, onSaved }: { orgId: string; settings: CashSettings; defaults: CashSettings; onSaved: () => void }) {
  const [days, setDays] = useState(String(settings.holdDays));
  const [limit, setLimit] = useState(rupeeText(settings.holdLimitMinor) || '0');
  const [every, setEvery] = useState(String(settings.remindEveryDays));
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const holdDays = wholeIn(days, 0, 90);
  const holdLimitMinor = paiseOrZero(limit);
  const remindEveryDays = wholeIn(every, 1, 30);
  const errors = {
    days: holdDays === null ? cb.holdDaysError : undefined,
    limit: holdLimitMinor === null ? cb.holdLimitError : undefined,
    every: remindEveryDays === null ? cb.remindEveryError : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (Object.values(errors).some(Boolean)) return;
    await saveCashSettings(orgId, { holdDays: holdDays!, holdLimitMinor: holdLimitMinor!, remindEveryDays: remindEveryDays! });
    setSaved(true);
    onSaved();
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <section className="card" aria-labelledby="cash-settings">
      <h2 id="cash-settings">{ct.areas.cash.title}</h2>
      <p className="muted small">{cb.standard(defaults.holdDays, money(defaults.holdLimitMinor), defaults.remindEveryDays)}</p>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="holdDays" type="number" label={cb.holdDays} hint={cb.holdDaysHint} value={days} onChange={setDays} error={err('days')} />
        <TextField name="holdLimitMinor" label={cb.holdLimit} hint={cb.holdLimitHint} value={limit} onChange={setLimit} error={err('limit')} />
        <TextField name="remindEveryDays" type="number" label={cb.remindEvery} value={every} onChange={setEvery} error={err('every')} />
        <div className="span-2">
          {saved && <Notice tone="ok">{cb.settingsSaved}</Notice>}
          <FormError error={error} />
          <div className="toolbar">
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? t.saving : cb.saveSettings}
            </button>
          </div>
        </div>
      </Form>
    </section>
  );
}

export function CashSettingsPage() {
  const { org } = useWorkspace();
  const data = useAsync(() => (org ? cashSettings(org.id) : Promise.resolve(null)), [org?.id]);
  if (!org) return <NoOrgState />;
  const d = data.data;
  return (
    <>
      <header className="page-header">
        <PageTitle>{cb.navSettings}</PageTitle>
        <p className="muted">{cb.settingsIntro}</p>
      </header>
      {data.loading && !d ? (
        <SkeletonRows />
      ) : !d ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <SettingsForm key={JSON.stringify(d.settings)} orgId={org.id} settings={d.settings} defaults={d.defaults} onSaved={data.reload} />
      )}
    </>
  );
}
