import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { headOfficeOnly, type ModuleConfig, type ModuleKey, MODULE_KEYS, MODULES, type ModuleState, moduleStateAt, orgWideOnly, readModules, seenConfig, setModules } from '../../data/modules';
import { PageTitle } from '../../shared/pageTitle';
import { Badge, ErrorState, NoOrgState, SkeletonRows, TableWrap, type Tone } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { FormError, SelectField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

// Master Control → Modules (docs/MODULE_SWITCHES.md): which parts of StoryMaze an organization uses, On, Coming soon or Off,
// for the whole organization and, where a branch is set differently, for that branch. Super Admins change them;
// Owners (config.manage) see them. Server: functions/src/organization/modules.ts (modules-set), which the router
// then follows for every call (functions/src/core/router.ts).

const STATES: ModuleState[] = ['ON', 'UPCOMING', 'COMING_SOON', 'OFF'];
const TONE: Record<ModuleState, Tone> = { ON: 'ok', UPCOMING: 'warn', COMING_SOON: 'info', OFF: 'muted' };
/** In a branch's list: the branch follows the organization. */
const FOLLOW = '';
type Choice = ModuleState | typeof FOLLOW;

/** The stored choice for each module where the switches are being looked at: a branch's own, or the organization's. */
function storedChoices(cfg: ModuleConfig, branchId: string | null): Record<ModuleKey, Choice> {
  return Object.fromEntries(MODULE_KEYS.map((k) => [k, branchId ? (cfg.branches[branchId]?.[k] ?? FOLLOW) : moduleStateAt(cfg, k)])) as Record<ModuleKey, Choice>;
}

/**
 * The modules switched here: head office's own (the website) only on head office's list for the whole organization,
 * where its one switch is, and those with one switch for the whole organization (policy circulars) only on the
 * organization's list (the server refuses them anywhere else).
 */
const switchedHere = (headOffice: boolean, branchId: string | null) => MODULE_KEYS.filter((k) => (!headOfficeOnly(k) || (headOffice && !branchId)) && (!orgWideOnly(k) || !branchId));

function Switches({ orgId, headOffice, cfg, editable, onSaved }: { orgId: string; headOffice: boolean; cfg: ModuleConfig; editable: boolean; onSaved: () => void }) {
  const { branches, branchName } = useWorkspace();
  const [where, setWhere] = useState<string>(FOLLOW);
  const branchId = where || null;
  const keys = switchedHere(headOffice, branchId);
  const elsewhere = MODULE_KEYS.filter((k) => !keys.includes(k) && headOfficeOnly(k));
  const wholeOrgOnly = MODULE_KEYS.filter((k) => !keys.includes(k) && orgWideOnly(k));
  const stored = storedChoices(cfg, branchId);
  const [edits, setEdits] = useState<Partial<Record<ModuleKey, Choice>>>({});
  const [saved, setSaved] = useState<number | null>(null);
  const choice = (k: ModuleKey) => edits[k] ?? stored[k];
  const changed = keys.filter((k) => choice(k) !== stored[k]);
  const active = branches.filter((b) => b.status === 'ACTIVE');
  // On the organization's list: the branches where a module is set differently from it.
  const differs = (k: ModuleKey) =>
    Object.entries(orgWideOnly(k) ? {} : cfg.branches)
      .filter(([, s]) => s[k] !== undefined && s[k] !== moduleStateAt(cfg, k))
      .map(([b, s]) => `${branchName(b)} (${ct.moduleState[s[k]!]})`);

  const { busy, error, submit } = useSubmit(async () => {
    setSaved(null);
    if (!changed.length) return setSaved(0);
    // Only what changed is sent; a branch set back to "follow" sends null, which clears its own state.
    const states = Object.fromEntries(changed.map((k) => [k, choice(k) || null])) as Partial<Record<ModuleKey, ModuleState | null>>;
    const result = await setModules(orgId, branchId, states);
    setEdits({});
    setSaved(result.changed.length);
    onSaved();
  });

  const pick = (k: ModuleKey, v: Choice) => {
    setSaved(null);
    setEdits((e) => ({ ...e, [k]: v }));
  };
  const moveTo = (b: string) => {
    setWhere(b);
    setEdits({});
    setSaved(null);
  };

  return (
    <form onSubmit={submit} noValidate>
      {active.length > 0 && (
        <SelectField
          label={ct.modulesWhere}
          value={where}
          options={[{ value: FOLLOW, label: ct.modulesWholeOrg }, ...active.map((b) => ({ value: b.id, label: b.name }))]}
          onChange={moveTo}
          hint={branchId ? ct.modulesBranchHint : undefined}
        />
      )}
      <section className="card">
        <TableWrap label={ct.modulesTitle}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{ct.modulesColModule}</th>
                <th scope="col">{ct.modulesColState}</th>
                {!branchId && <th scope="col">{ct.modulesColBranches}</th>}
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => {
                const def = MODULES[k];
                const current = choice(k);
                const orgState = moduleStateAt(cfg, k);
                const shown: ModuleState = current || orgState;
                return (
                  <tr key={k}>
                    <th scope="row">
                      <strong>{def.label}</strong>
                      <div className="muted small">{def.about}</div>
                      {'member' in def && def.member && <div className="small">{ct.modulesMember}</div>}
                    </th>
                    <td data-label={ct.modulesColState}>
                      {editable ? (
                        <select value={current} onChange={(e) => pick(k, e.target.value as Choice)} aria-label={ct.stateFor(def.label)}>
                          {branchId && <option value={FOLLOW}>{ct.modulesFollow(ct.moduleState[orgState])}</option>}
                          {STATES.map((s) => (
                            <option key={s} value={s}>
                              {ct.moduleState[s]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Badge tone={TONE[shown]}>{current ? ct.moduleState[shown] : ct.modulesFollow(ct.moduleState[orgState])}</Badge>
                      )}
                    </td>
                    {!branchId && <td data-label={ct.modulesColBranches}>{differs(k).join(', ') || ct.modulesNone}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
        {editable && (
          <>
            <FormError error={error} />
            {saved !== null && <Notice tone="ok">{ct.modulesSaved(saved)}</Notice>}
            <button type="submit" className="btn btn-filled" disabled={busy}>
              {busy ? t.saving : ct.modulesSave}
            </button>
          </>
        )}
      </section>
      {elsewhere.length > 0 && <p className="muted small">{ct.modulesHeadOffice(elsewhere.map((k) => MODULES[k].label))}</p>}
      {wholeOrgOnly.length > 0 && <p className="muted small">{ct.modulesWholeOrgOnly(wholeOrgOnly.map((k) => MODULES[k].label).join(', '))}</p>}
      <p className="muted small">{ct.modulesNote}</p>
    </form>
  );
}

export function ModulesPage() {
  const { claims } = useAuth();
  const { org, reloadModules } = useWorkspace();
  // Read here afresh (not the console's copy from when it opened), so the page shows what is stored now.
  const data = useAsync(() => (org ? readModules(org.id) : Promise.resolve(null)), [org?.id]);
  if (!org) return <NoOrgState />;
  const editable = claims.sa;
  return (
    <>
      <header className="page-header">
        <PageTitle>{ct.modulesTitle}</PageTitle>
        <p className="muted">{ct.modulesIntro}</p>
        {!editable && <p className="muted">{ct.modulesReadOnly}</p>}
      </header>
      {data.loading ? (
        <SkeletonRows />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : (
        <Switches
          key={org.id}
          orgId={org.id}
          headOffice={org.type === 'CORPORATE'}
          // Staff who may look see an Upcoming module as Off, as everywhere else (D94).
          cfg={seenConfig(data.data, claims.sa)}
          editable={editable}
          onSaved={() => {
            data.reload();
            // The menu, the Dashboard and the page guards follow the new switches at once.
            reloadModules();
          }}
        />
      )}
    </>
  );
}
