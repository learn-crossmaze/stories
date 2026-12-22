// Master control → Facebook leads (Super Admins; docs/ENQUIRIES.md §7): the Facebook page whose lead ads (on Facebook
// and Instagram) come in as enquiries, its keys (sealed on the server, never shown again), which branch each lead form
// goes to, the webhook to paste in Meta, and the leads lately received. Server: functions/src/enquiries/meta.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { checkMeta, metaSettings, type MetaSettings, metaWebhookUrl, retryMetaLead, saveMeta } from '../../data/enquiries';
import { services } from '../../data/services';
import { paths } from '../../paths';
import { when } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { eq } from '../../strings/enquiries';
import { FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const LeadStatusBadge = makeStatusBadge<string>({ RECEIVED: 'info', DONE: 'ok', FAILED: 'danger' }, eq.leadStatus);

/** Facebook's ids are long numbers: kept as text. */
const GRAPH_ID = /^\d{1,30}$/;

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="lookup-bar">
        <input readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="btn btn-outlined"
          onClick={() =>
            void navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? eq.copied : eq.copy}
        </button>
      </div>
    </div>
  );
}

type Key = 'pageToken' | 'appSecret' | 'verifyToken';
const keyHint = (k: MetaSettings['keys'][Key]) => (k.unreadable ? eq.keyUnreadable : k.saved ? eq.keySaved : eq.keyNeeded);

function Connection({ orgId, data, onSaved }: { orgId: string; data: MetaSettings; onSaved: () => void }) {
  const { branches } = useWorkspace();
  const active = branches.filter((b) => b.status === 'ACTIVE');
  const [f, setF] = useState({ enabled: data.enabled, pageId: data.pageId, pageName: data.pageName, defaultBranchId: data.defaultBranchId ?? '' });
  const [keys, setKeys] = useState<Record<Key, string>>({ pageToken: '', appSecret: '', verifyToken: '' });
  const [forms, setForms] = useState(() => Object.entries(data.forms).map(([formId, v]) => ({ formId, name: v.name, branchId: v.branchId })));
  const [newForm, setNewForm] = useState('');
  const [saved, setSaved] = useState(false);
  const [checked, setChecked] = useState<string | null>(null);
  const check = useAction();
  const save = useSubmit(async () => {
    setSaved(false);
    await saveMeta(orgId, {
      enabled: f.enabled,
      pageId: f.pageId.trim(),
      pageName: f.pageName.trim(),
      defaultBranchId: f.defaultBranchId || null,
      forms: forms.filter((x) => x.branchId),
      pageToken: keys.pageToken.trim(),
      appSecret: keys.appSecret.trim(),
      verifyToken: keys.verifyToken.trim(),
    });
    setKeys({ pageToken: '', appSecret: '', verifyToken: '' });
    setSaved(true);
    onSaved();
  });
  const runCheck = () =>
    check.run(async () => {
      setChecked(null);
      const r = await checkMeta(orgId);
      setF((x) => ({ ...x, pageName: r.pageName || x.pageName }));
      // The page's forms not listed yet join the list, going to the branch for other forms until one is chosen.
      setForms((list) => [...list, ...r.forms.filter((g) => !list.some((x) => x.formId === g.id)).map((g) => ({ formId: g.id, name: g.name, branchId: f.defaultBranchId }))]);
      setChecked(eq.fbChecked(r.pageName, r.forms.length));
    });
  const branchOptions = [{ value: '', label: eq.noBranch }, ...active.map((b) => ({ value: b.id, label: b.name }))];
  return (
    <section className="card" aria-labelledby="fb-conn">
      <h2 id="fb-conn">{eq.fbConnection}</h2>
      <p className={data.enabled ? '' : 'muted'}>{data.enabled ? eq.fbStatusOn(data.pageName || data.pageId) : eq.fbStatusOff}</p>
      <form onSubmit={save.submit} noValidate className="form-grid">
        <label className="check span-2">
          <input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> {eq.fbEnabled}
        </label>
        <TextField name="pageId" label={eq.fbPageId} hint={eq.fbPageIdHint} value={f.pageId} onChange={(pageId) => setF({ ...f, pageId })} autoComplete="off" />
        <TextField name="pageName" label={eq.fbPageName} value={f.pageName} onChange={(pageName) => setF({ ...f, pageName })} autoComplete="off" />
        <div className="span-2">
          <TextField
            name="pageToken"
            label={eq.fbPageToken}
            type="password"
            hint={keyHint(data.keys.pageToken)}
            value={keys.pageToken}
            onChange={(pageToken) => setKeys({ ...keys, pageToken })}
            autoComplete="new-password"
          />
        </div>
        <TextField
          name="appSecret"
          label={eq.fbAppSecret}
          type="password"
          hint={keyHint(data.keys.appSecret)}
          value={keys.appSecret}
          onChange={(appSecret) => setKeys({ ...keys, appSecret })}
          autoComplete="new-password"
        />
        <TextField
          name="verifyToken"
          label={eq.fbVerifyToken}
          type="password"
          hint={data.keys.verifyToken.saved ? keyHint(data.keys.verifyToken) : eq.fbVerifyTokenHint}
          value={keys.verifyToken}
          onChange={(verifyToken) => setKeys({ ...keys, verifyToken })}
          autoComplete="new-password"
        />
        <div className="span-2">
          <SelectField
            name="defaultBranchId"
            label={eq.fbDefaultBranch}
            hint={eq.fbDefaultBranchHint}
            value={f.defaultBranchId}
            onChange={(defaultBranchId) => setF({ ...f, defaultBranchId })}
            options={branchOptions}
          />
        </div>
        <fieldset className="choices span-2">
          <legend>{eq.fbForms}</legend>
          <p className="muted small">{eq.fbFormsHint}</p>
          {forms.map((x, i) => (
            <div key={x.formId} className="row">
              <span>
                {x.name || x.formId} <span className="muted small mono">{x.formId}</span>
              </span>
              <SelectField
                name={`forms.${i}.branchId`}
                label={eq.fbFormBranch}
                value={x.branchId}
                onChange={(branchId) => setForms((list) => list.map((y, j) => (j === i ? { ...y, branchId } : y)))}
                options={branchOptions}
              />
              <button type="button" className="btn btn-text" onClick={() => setForms((list) => list.filter((_, j) => j !== i))}>
                {eq.fbRemoveForm(x.name || x.formId)}
              </button>
            </div>
          ))}
          <div className="row">
            <TextField label={eq.fbFormId} value={newForm} onChange={setNewForm} autoComplete="off" />
            <button
              type="button"
              className="btn btn-outlined"
              disabled={!GRAPH_ID.test(newForm.trim()) || forms.some((x) => x.formId === newForm.trim())}
              onClick={() => {
                setForms((list) => [...list, { formId: newForm.trim(), name: '', branchId: f.defaultBranchId }]);
                setNewForm('');
              }}
            >
              {eq.fbAddForm}
            </button>
          </div>
        </fieldset>
        <div className="span-2">
          <FormError error={save.error} />
          {saved && <Notice tone="ok">{eq.fbSaved}</Notice>}
          {checked && <Notice tone="ok">{checked}</Notice>}
          {check.error && <Notice tone="error">{check.error}</Notice>}
          <div className="actions">
            <button type="submit" className="btn btn-filled" disabled={save.busy}>
              {save.busy ? t.saving : eq.fbSave}
            </button>
            <button type="button" className="btn btn-outlined" disabled={check.busy || !data.pageId || !data.keys.pageToken.saved} onClick={() => void runCheck()}>
              {check.busy ? t.loading : eq.fbCheck}
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}

function Leads({ orgId, data, onChanged }: { orgId: string; data: MetaSettings; onChanged: () => void }) {
  const { branchName } = useWorkspace();
  const retry = useAction();
  const [retried, setRetried] = useState(false);
  return (
    <section className="card" aria-labelledby="fb-leads">
      <h2 id="fb-leads">{eq.fbLeads}</h2>
      {retried && <Notice tone="ok">{eq.retried}</Notice>}
      {retry.error && <Notice tone="error">{retry.error}</Notice>}
      {!data.leads.length ? (
        <EmptyState icon="chat" title={eq.fbNoLeads} message={eq.fbIntro} />
      ) : (
        <TableWrap label={eq.fbLeads}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{eq.colReceived}</th>
                <th scope="col">{eq.colLead}</th>
                <th scope="col">{eq.colForm}</th>
                <th scope="col">{eq.colStatus}</th>
                <th scope="col">{eq.colProblem}</th>
                <th scope="col">{eq.colTries}</th>
              </tr>
            </thead>
            <tbody>
              {data.leads.map((l) => (
                <tr key={l.id}>
                  <td className="nowrap">{l.receivedAt ? when(new Date(l.receivedAt)) : '—'}</td>
                  <td className="mono small">{l.enquiryId ? <Link to={paths.adminEnquiry(l.enquiryId)}>{eq.openEnquiry}</Link> : l.id}</td>
                  <td className="small">
                    {data.forms[l.formId]?.name || l.formId}
                    {l.branchId && <span className="muted"> · {branchName(l.branchId)}</span>}
                  </td>
                  <td>
                    <LeadStatusBadge status={l.status} />
                  </td>
                  <td className="small">{l.error ?? ''}</td>
                  <td>
                    {l.tries}
                    {l.status === 'FAILED' && (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="btn btn-text"
                          disabled={retry.busy}
                          aria-label={eq.retryFor(l.id)}
                          onClick={() =>
                            void retry.run(async () => {
                              setRetried(false);
                              await retryMetaLead(orgId, l.id);
                              setRetried(true);
                              onChanged();
                            })
                          }
                        >
                          {eq.retry}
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
  );
}

export function FacebookLeadsPage() {
  const { org } = useWorkspace();
  const data = useAsync(() => (org ? metaSettings(org.id) : Promise.resolve(null)), [org?.id]);
  if (!org) return <NoOrgState />;
  const { fns } = services();
  return (
    <>
      <header className="page-header">
        <PageTitle>{eq.navFacebook}</PageTitle>
        <p className="muted">{eq.fbIntro}</p>
      </header>
      {data.loading && !data.data ? (
        <SkeletonRows />
      ) : !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <Connection key={JSON.stringify([data.data.enabled, data.data.pageId, data.data.forms, data.data.keys])} orgId={org.id} data={data.data} onSaved={data.reload} />
          <section className="card" aria-labelledby="fb-webhook">
            <h2 id="fb-webhook">{eq.fbWebhook}</h2>
            <p className="small muted">{eq.fbWebhookIntro}</p>
            <CopyField label={eq.fbCallbackUrl} value={metaWebhookUrl(fns.region, fns.app.options.projectId ?? 'PROJECT', org.id)} />
          </section>
          <Leads orgId={org.id} data={data.data} onChanged={data.reload} />
        </>
      )}
    </>
  );
}
