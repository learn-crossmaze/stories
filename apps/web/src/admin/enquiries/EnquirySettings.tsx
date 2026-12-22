// Master control → Enquiry settings (docs/ENQUIRIES.md §6): whether the website's membership enquiries become
// enquiries by themselves, and the refer-a-friend reward, for the organization and for a branch where it differs.
// Server: `enquiries-settings`, `enquiries-saveSettings`, `enquiries-saveBranchSettings`.
import { useState } from 'react';

import { type BranchEnquirySettings, enquirySettings, type EnquirySettings, type RewardRule, rupeesToPaise, saveBranchEnquirySettings, saveEnquirySettings } from '../../data/enquiries';
import { money } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { eq } from '../../strings/enquiries';
import { FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

type Kind = RewardRule['kind'];
const KINDS: Kind[] = ['NONE', 'DISCOUNT', 'DAYS'];

/** A reward as it is being typed: its kind, and the amount (whole rupees) or days as text. */
interface Draft {
  kind: Kind;
  rupees: string;
  days: string;
}
const draftOf = (r: RewardRule | null): Draft => ({
  kind: r?.kind ?? 'NONE',
  rupees: r?.kind === 'DISCOUNT' ? String(r.amountMinor / 100) : '',
  days: r?.kind === 'DAYS' ? String(r.days) : '',
});

/** The reward a draft stands for, or the problem with it. */
export function rewardOf(d: Draft): { rule: RewardRule } | { error: { at: 'rupees' | 'days'; text: string } } {
  if (d.kind === 'NONE') return { rule: { kind: 'NONE' } };
  if (d.kind === 'DISCOUNT') {
    const paise = rupeesToPaise(d.rupees);
    return paise === null || paise > 1_000_000 ? { error: { at: 'rupees', text: eq.wholeRupees } } : { rule: { kind: 'DISCOUNT', amountMinor: paise } };
  }
  const days = Number(d.days.trim());
  return Number.isInteger(days) && days >= 1 && days <= 366 ? { rule: { kind: 'DAYS', days } } : { error: { at: 'days', text: eq.daysRange } };
}

function RewardFields({ draft, onChange, error, prefix }: { draft: Draft; onChange: (d: Draft) => void; error?: { at: string; text: string }; prefix: string }) {
  return (
    <>
      <SelectField
        name={`${prefix}kind`}
        label={eq.reward}
        hint={eq.rewardHint}
        value={draft.kind}
        onChange={(kind) => onChange({ ...draft, kind })}
        options={KINDS.map((k) => ({ value: k, label: eq.rewardKinds[k] }))}
      />
      {draft.kind === 'DISCOUNT' && (
        <TextField
          name={`${prefix}amountMinor`}
          label={eq.rewardAmount}
          value={draft.rupees}
          onChange={(rupees) => onChange({ ...draft, rupees })}
          error={error?.at === 'rupees' ? error.text : undefined}
        />
      )}
      {draft.kind === 'DAYS' && (
        <TextField name={`${prefix}days`} label={eq.rewardDays} value={draft.days} onChange={(days) => onChange({ ...draft, days })} error={error?.at === 'days' ? error.text : undefined} />
      )}
    </>
  );
}

function OrgForm({ orgId, settings, onSaved }: { orgId: string; settings: EnquirySettings; onSaved: () => void }) {
  const [websiteAuto, setWebsiteAuto] = useState(settings.websiteAuto);
  const [draft, setDraft] = useState(() => draftOf(settings.reward));
  const [problem, setProblem] = useState<{ at: string; text: string } | undefined>();
  const [saved, setSaved] = useState(false);
  const save = useSubmit(async () => {
    setSaved(false);
    const r = rewardOf(draft);
    if ('error' in r) return setProblem(r.error);
    setProblem(undefined);
    await saveEnquirySettings(orgId, { websiteAuto, reward: r.rule });
    setSaved(true);
    onSaved();
  });
  return (
    <section className="card" aria-labelledby="enq-org">
      <h2 id="enq-org">{eq.orgSettings}</h2>
      <form onSubmit={save.submit} noValidate className="form-grid">
        <div className="span-2">
          <label className="check">
            <input type="checkbox" checked={websiteAuto} onChange={(e) => setWebsiteAuto(e.target.checked)} /> {eq.websiteAuto}
          </label>
          <p className="muted small">{eq.websiteAutoHint}</p>
        </div>
        <RewardFields draft={draft} onChange={setDraft} error={problem} prefix="" />
        <div className="span-2">
          <FormError error={save.error} />
          {saved && <Notice tone="ok">{eq.saved}</Notice>}
          <button type="submit" className="btn btn-filled" disabled={save.busy}>
            {save.busy ? t.saving : eq.save}
          </button>
        </div>
      </form>
    </section>
  );
}

type Auto = 'ORG' | 'ON' | 'OFF';

function BranchForm({ orgId, branchId, own, org, onSaved }: { orgId: string; branchId: string; own: BranchEnquirySettings | undefined; org: EnquirySettings; onSaved: () => void }) {
  const [auto, setAuto] = useState<Auto>(own?.websiteAuto === true ? 'ON' : own?.websiteAuto === false ? 'OFF' : 'ORG');
  const [ownReward, setOwnReward] = useState(!!own?.reward);
  const [draft, setDraft] = useState(() => draftOf(own?.reward ?? null));
  const [problem, setProblem] = useState<{ at: string; text: string } | undefined>();
  const [saved, setSaved] = useState(false);
  const store = async (s: BranchEnquirySettings) => {
    setSaved(false);
    await saveBranchEnquirySettings(orgId, branchId, s);
    setSaved(true);
    onSaved();
  };
  const save = useSubmit(async () => {
    const r = ownReward ? rewardOf(draft) : null;
    if (r && 'error' in r) return setProblem(r.error);
    setProblem(undefined);
    await store({ websiteAuto: auto === 'ORG' ? null : auto === 'ON', reward: r ? r.rule : null });
  });
  const reset = useSubmit(() => store({ websiteAuto: null, reward: null }));
  const follows = !own || (own.websiteAuto === null && own.reward === null);
  return (
    <form onSubmit={save.submit} noValidate className="form-grid">
      <p className="span-2 muted">{follows ? eq.branchFollows : eq.branchOwn}</p>
      <div className="span-2">
        <SelectField
          name="websiteAuto"
          label={eq.websiteAuto}
          value={auto}
          onChange={setAuto}
          options={[
            { value: 'ORG', label: `${eq.followOrg} (${org.websiteAuto ? eq.on : eq.off})` },
            { value: 'ON', label: eq.on },
            { value: 'OFF', label: eq.off },
          ]}
        />
      </div>
      <div className="span-2">
        <SelectField
          name="ownReward"
          label={eq.reward}
          value={ownReward ? 'OWN' : 'ORG'}
          onChange={(v) => setOwnReward(v === 'OWN')}
          options={[
            { value: 'ORG', label: `${eq.followOrg} (${eq.rewardText(org.reward, money)})` },
            { value: 'OWN', label: eq.ownValue },
          ]}
        />
      </div>
      {ownReward && <RewardFields draft={draft} onChange={setDraft} error={problem} prefix="reward." />}
      <div className="span-2">
        <FormError error={save.error ?? reset.error} />
        {saved && <Notice tone="ok">{eq.saved}</Notice>}
        <div className="actions">
          <button type="submit" className="btn btn-filled" disabled={save.busy || reset.busy}>
            {save.busy ? t.saving : eq.save}
          </button>
          {!follows && (
            <button type="button" className="btn btn-text" disabled={save.busy || reset.busy} onClick={() => void reset.submit()}>
              {eq.backToOrg}
            </button>
          )}
        </div>
      </div>
    </form>
  );
}

export function EnquirySettingsPage() {
  const { org, branches } = useWorkspace();
  const data = useAsync(() => (org ? enquirySettings(org.id) : Promise.resolve(null)), [org?.id]);
  const [branchId, setBranchId] = useState('');
  if (!org) return <NoOrgState />;
  const active = branches.filter((b) => b.status === 'ACTIVE');
  const chosen = branchId || active[0]?.id || '';
  return (
    <>
      <header className="page-header">
        <PageTitle>{eq.navSettings}</PageTitle>
        <p className="muted">{eq.settingsIntro}</p>
      </header>
      {data.loading && !data.data ? (
        <SkeletonRows />
      ) : !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <OrgForm key={JSON.stringify(data.data.settings)} orgId={org.id} settings={data.data.settings} onSaved={data.reload} />
          {active.length > 0 && (
            <section className="card" aria-labelledby="enq-branch">
              <h2 id="enq-branch">{eq.branchSettings}</h2>
              <SelectField label={eq.pickBranch} value={chosen} onChange={setBranchId} options={active.map((b) => ({ value: b.id, label: b.name }))} />
              {chosen && (
                <BranchForm
                  key={`${chosen}:${JSON.stringify(data.data.branches[chosen] ?? null)}`}
                  orgId={org.id}
                  branchId={chosen}
                  own={data.data.branches[chosen]}
                  org={data.data.settings}
                  onSaved={data.reload}
                />
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}
