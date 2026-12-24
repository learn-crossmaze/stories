import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { command } from '../../data/api';
import { ID_DETAILS } from '../../data/control';
import { paths } from '../../paths';
import { type ChecklistTemplateItem, type Designation, getChecklistTemplates, listDesignations } from '../../data/hr';
import { FIELD_LABELS, PROFILE_FIELDS, type ProfileField, requiredFields, saveRequiredFields } from '../../data/selfOnboarding';
import { PageTitle } from '../../shared/pageTitle';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ErrorState, Icon, NoOrgState, SkeletonRows, StatusBadge, TableWrap } from '../../shared/ui';
import { ConfirmWithReason, Dialog, DialogActions, FormError, TextField, useSubmit } from '../components/Dialog';
import { ht } from '../../strings/hr';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { listRoles } from '../../data/roles';
import { ux } from '../../strings/users';
import { titleAccessText, TitleAccessDialog } from './TitleAccess';

function DesignationDialog({ orgId, designation, onClose, onSaved }: { orgId: string; designation?: Designation; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(designation?.name ?? '');
  const [touched, setTouched] = useState(false);
  const nameError = name.trim().length < 2 ? t.required : undefined;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    if (designation) await command('designations-rename', { orgId, designationId: designation.id, name: name.trim() });
    else await command('designations-create', { orgId, name: name.trim() });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={designation ? t.rename : ht.designationNew} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={ht.designationName} value={name} onChange={setName} error={touched ? nameError : undefined} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={designation ? t.save : t.create} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

const slug = (label: string, taken: Set<string>) => {
  const base =
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'item';
  let key = base;
  for (let i = 2; taken.has(key); i++) key = `${base}-${i}`;
  return key;
};

function ChecklistEditor({ title, items, onChange }: { title: string; items: ChecklistTemplateItem[]; onChange: (v: ChecklistTemplateItem[]) => void }) {
  const [draft, setDraft] = useState('');
  const update = (i: number, patch: Partial<ChecklistTemplateItem>) => onChange(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <fieldset className="choices">
      <legend>{title}</legend>
      <div className="checklist-editor">
        {items.map((item, i) => (
          <div key={item.key} className="checklist-row">
            <input type="text" value={item.label} aria-label={`${ht.itemLabel} ${i + 1}`} onChange={(e) => update(i, { label: e.target.value })} />
            <label className="check">
              <input type="checkbox" checked={item.required} onChange={(e) => update(i, { required: e.target.checked })} />
              {ht.required}
            </label>
            <button type="button" className="btn btn-text" disabled={items.length <= 1} onClick={() => onChange(items.filter((_, j) => j !== i))}>
              {ht.removeItem}
            </button>
          </div>
        ))}
        <div className="checklist-row">
          <input type="text" value={draft} placeholder={ht.itemLabel} aria-label={ht.addItem} onChange={(e) => setDraft(e.target.value)} />
          <button
            type="button"
            className="btn btn-outlined"
            disabled={draft.trim().length < 2 || items.length >= 30}
            onClick={() => {
              onChange([...items, { key: slug(draft, new Set(items.map((x) => x.key))), label: draft.trim(), required: false }]);
              setDraft('');
            }}
          >
            <Icon name="plus" /> {ht.addItem}
          </button>
        </div>
      </div>
    </fieldset>
  );
}

/** Settings → Job titles & checklists. */
/** Settings → Jobs: which personal details staff must fill in themselves (self-onboarding). */
function SelfOnboardingSettings({ orgId }: { orgId: string }) {
  const current = useAsync(() => requiredFields(orgId), [orgId]);
  const [fields, setFields] = useState<ProfileField[]>([]);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (current.data) setFields(current.data);
  }, [current.data]);
  const save = useSubmit(async () => {
    setSaved(false);
    await saveRequiredFields(
      orgId,
      PROFILE_FIELDS.filter((f) => fields.includes(f)),
    );
    setSaved(true);
  });
  return (
    <section className="section" aria-labelledby="ob-settings">
      <h2 id="ob-settings">{ht.obSettingsTitle}</h2>
      <p className="muted">{ht.obSettingsIntro}</p>
      {current.loading ? (
        <SkeletonRows rows={2} />
      ) : current.error ? (
        <ErrorState message={current.error} onRetry={current.reload} />
      ) : (
        <form onSubmit={save.submit} noValidate>
          <fieldset className="choices ob-fields">
            <legend className="sr-only">{ht.obSettingsTitle}</legend>
            {PROFILE_FIELDS.filter((f) => !(ID_DETAILS as readonly string[]).includes(f)).map((f) => (
              <label key={f} className="check">
                <input
                  type="checkbox"
                  checked={fields.includes(f)}
                  onChange={(e) => {
                    setSaved(false);
                    setFields((x) => (e.target.checked ? [...x, f] : x.filter((y) => y !== f)));
                  }}
                />{' '}
                {FIELD_LABELS[f]}
              </label>
            ))}
          </fieldset>
          {/* The ID, bank and pay details follow Staff details alone (data/selfOnboarding.ts withIdDetails, review 2026-12-24). */}
          <p className="muted small">
            {ht.obIdsElsewhere} <Link to={paths.adminSettingsStaff}>{ht.obIdsElsewhereLink}</Link>
          </p>
          <FormError error={save.error} />
          {saved && <Notice tone="ok">{ht.saved}</Notice>}
          <div className="row">
            <button type="submit" className="btn btn-filled" disabled={save.busy}>
              {save.busy ? t.loading : ht.obSaveSettings}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

export function JobSettingsPage() {
  const { claims } = useAuth();
  const { org } = useWorkspace();
  const designations = useAsync(() => (org ? listDesignations(org.id) : Promise.resolve([])), [org?.id]);
  // Default access is set by those who manage roles at every branch (job titles are organisation-wide; D96).
  const setsAccess = !!org && can(claims, 'staff.manageRoles', org.id) && branchScope(claims, org.id) === 'ALL';
  const ownRoles = useAsync(
    () => (org && setsAccess ? listRoles(org.id).then((r) => new Map(r.custom.map((c) => [c.id, c.name]))) : Promise.resolve(new Map<string, string>())),
    [org?.id, setsAccess],
  );
  const [access, setAccess] = useState<Designation | null>(null);
  const templates = useAsync(() => (org ? getChecklistTemplates(org.id) : Promise.resolve(null)), [org?.id]);
  const [editing, setEditing] = useState<Designation | 'new' | null>(null);
  const [archiving, setArchiving] = useState<Designation | null>(null);
  const [onboarding, setOnboarding] = useState<ChecklistTemplateItem[]>([]);
  const [offboarding, setOffboarding] = useState<ChecklistTemplateItem[]>([]);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    if (templates.data) {
      setOnboarding(templates.data.onboarding);
      setOffboarding(templates.data.offboarding);
    }
  }, [templates.data]);
  const save = useSubmit(async () => {
    if (!org) return;
    setSaved(false);
    const clean = (items: ChecklistTemplateItem[]) => items.filter((i) => i.label.trim().length >= 2).map((i) => ({ ...i, label: i.label.trim() }));
    await command('hr-setChecklists', { orgId: org.id, onboarding: clean(onboarding), offboarding: clean(offboarding) });
    setSaved(true);
  });
  if (!org) return <NoOrgState />;

  return (
    <>
      <header className="page-header">
        <PageTitle>{ht.navJobSettings}</PageTitle>
        <p className="muted">{ht.jobSettingsIntro}</p>
      </header>

      <section className="section">
        <div className="page-header-row">
          <h2>{ht.designations}</h2>
          <button type="button" className="btn btn-outlined" onClick={() => setEditing('new')}>
            <Icon name="plus" /> {ht.designationNew}
          </button>
        </div>
        {designations.loading ? (
          <SkeletonRows rows={2} />
        ) : designations.error ? (
          <ErrorState message={designations.error} onRetry={designations.reload} />
        ) : !designations.data?.length ? (
          <p className="muted">{ht.designationsEmpty}</p>
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{ht.designationName}</th>
                  <th scope="col">{ux.titleAccess}</th>
                  <th scope="col">Status</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {designations.data.map((d) => (
                  <tr key={d.id}>
                    <td>{d.name}</td>
                    <td>{titleAccessText(d.access, ownRoles.data ?? new Map())}</td>
                    <td>
                      <StatusBadge status={d.status} />
                    </td>
                    <td className="cell-actions">
                      {d.status === 'ACTIVE' && (
                        <>
                          <button type="button" className="btn btn-text" onClick={() => setEditing(d)}>
                            {t.rename}
                          </button>
                          {setsAccess && (
                            <button type="button" className="btn btn-text" onClick={() => setAccess(d)} aria-label={ux.titleAccessFor(d.name)}>
                              {ux.titleAccessEdit}
                            </button>
                          )}
                          <button type="button" className="btn btn-text" onClick={() => setArchiving(d)}>
                            {t.archive}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>

      <section className="section">
        <h2>{ht.checklists}</h2>
        <p className="muted">{ht.checklistsIntro}</p>
        {templates.loading ? (
          <SkeletonRows rows={3} />
        ) : templates.error ? (
          <ErrorState message={templates.error} onRetry={templates.reload} />
        ) : (
          <form onSubmit={save.submit} noValidate>
            <ChecklistEditor title={ht.onboardingChecklist} items={onboarding} onChange={setOnboarding} />
            <ChecklistEditor title={ht.offboardingChecklist} items={offboarding} onChange={setOffboarding} />
            <FormError error={save.error} />
            {saved && <Notice tone="ok">{ht.saved}</Notice>}
            <div className="row">
              <button type="submit" className="btn btn-filled" disabled={save.busy}>
                {save.busy ? t.loading : ht.saveChecklists}
              </button>
            </div>
          </form>
        )}
      </section>

      <SelfOnboardingSettings orgId={org.id} />

      {editing && <DesignationDialog orgId={org.id} designation={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={designations.reload} />}
      {access && <TitleAccessDialog org={org} designation={access} onClose={() => setAccess(null)} onSaved={designations.reload} />}
      {archiving && (
        <ConfirmWithReason
          title={ht.designationArchiveTitle(archiving.name)}
          body=""
          confirmLabel={t.archive}
          onClose={() => setArchiving(null)}
          onConfirm={async (reason) => {
            await command('designations-archive', { orgId: org.id, designationId: archiving.id, reason });
            designations.reload();
            setArchiving(null);
          }}
        />
      )}
    </>
  );
}
