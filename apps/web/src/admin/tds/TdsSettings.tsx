// TDS → Settings (docs/TDS.md §2): the organisation as deductor (its address and the person responsible; its TAN, PAN
// and registered name are the organisation's own, shown here and changed under Master Control → Organisation) and the
// sections offered on payments, with their rates and limits. One TAN files every branch, so only someone who records
// TDS for every branch changes them; anyone else sees them. Server: functions/src/tds/settings.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { saveTdsSettings, SECTION_RE, type TdsSection, type TdsSettings, tdsSettings } from '../../data/tds';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { tx } from '../../strings/tds';
import { Form, FormError, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

/** A section as typed: rates in per cent, amounts in whole rupees. */
interface Row {
  code: string;
  name: string;
  rate: string;
  individual: string;
  noPan: string;
  perPayment: string;
  perYear: string;
  perMonth: string;
  tags: string;
  aboveOnly: boolean;
  nri: boolean;
  active: boolean;
}

const bpText = (bp: number) => String(bp / 100);
const rupeeText = (minor: number) => String(minor / 100);
/** "1.5" → 150 basis points, read as text so no float creeps in; null when it isn't a rate from 0 to 50. */
export function bpOf(s: string): number | null {
  const [whole, part = '', ...rest] = s.trim().split('.');
  if (rest.length || !/^\d{1,2}$/.test(whole) || !/^\d{0,2}$/.test(part) || (s.includes('.') && !part)) return null;
  const bp = Number(whole) * 100 + Number(part.padEnd(2, '0'));
  return bp <= 5000 ? bp : null;
}
const wholeOf = (s: string) => (/^\d{1,9}$/.test(s.trim()) ? Number(s.trim()) * 100 : null);

const rowOf = (s: TdsSection): Row => ({
  code: s.code,
  name: s.name,
  rate: bpText(s.rateBp),
  individual: s.individualBp === null ? '' : bpText(s.individualBp),
  noPan: bpText(s.noPanBp),
  perPayment: rupeeText(s.perPaymentMinor),
  perYear: rupeeText(s.perYearMinor),
  perMonth: rupeeText(s.perMonthMinor),
  tags: s.tags.join(', '),
  aboveOnly: s.aboveOnly,
  nri: s.nri,
  active: s.active,
});

/** The section a row stands for, or null when something in it doesn't read. */
export function sectionOf(r: Row): TdsSection | null {
  const code = r.code.trim().toUpperCase();
  const rateBp = bpOf(r.rate);
  const individualBp = r.individual.trim() ? bpOf(r.individual) : null;
  const noPanBp = bpOf(r.noPan);
  const perPaymentMinor = wholeOf(r.perPayment);
  const perYearMinor = wholeOf(r.perYear);
  const perMonthMinor = wholeOf(r.perMonth);
  if (!SECTION_RE.test(code) || r.name.trim().length < 3 || rateBp === null || noPanBp === null || perPaymentMinor === null || perYearMinor === null || perMonthMinor === null) return null;
  if (r.individual.trim() && individualBp === null) return null;
  const tags = r.tags
    .split(',')
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);
  return { code, name: r.name.trim(), rateBp, individualBp, noPanBp, perPaymentMinor, perYearMinor, perMonthMinor, aboveOnly: r.aboveOnly, nri: r.nri, tags, active: r.active };
}

const BLANK: Row = { code: '', name: '', rate: '', individual: '', noPan: '20', perPayment: '0', perYear: '0', perMonth: '0', tags: '', aboveOnly: false, nri: false, active: true };

function SettingsForm({ orgId, settings, defaults, canManage, onDone }: { orgId: string; settings: TdsSettings; defaults: TdsSection[]; canManage: boolean; onDone: (note: string) => void }) {
  const [d, setD] = useState({ address: settings.deductor.address, responsible: settings.deductor.responsible, designation: settings.deductor.designation });
  const org = settings.deductor;
  const [rows, setRows] = useState<Row[]>(settings.sections.map(rowOf));
  const [touched, setTouched] = useState(false);
  const setRow = (i: number, patch: Partial<Row>) => setRows((was) => was.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const parsed = rows.map(sectionOf);
  const codes = parsed.map((s) => s?.code ?? '');
  const badRows = parsed.map((s, i) => !s || codes.indexOf(s.code) !== i);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (badRows.some(Boolean) || !rows.length) return;
    await saveTdsSettings(orgId, {
      deductor: { address: d.address.trim(), responsible: d.responsible.trim(), designation: d.designation.trim() },
      sections: parsed.filter((s): s is TdsSection => s !== null),
    });
    onDone(tx.settingsSaved);
  });
  const c = tx.sectionCols;
  const off = !canManage;
  const locked = off || busy;
  return (
    <Form onSubmit={submit} issues={issues}>
      {off && <p className="muted">{tx.settingsAllOnly}</p>}
      <fieldset disabled={off || busy} className="form-grid">
        <legend>{tx.deductorTitle}</legend>
        <dl className="facts span-2">
          <div>
            <dt>{tx.deductorName}</dt>
            <dd>{org.name || tx.notEntered}</dd>
          </div>
          <div>
            <dt>{tx.tan}</dt>
            <dd>{org.tan || tx.notEntered}</dd>
          </div>
          <div>
            <dt>{tx.pan}</dt>
            <dd>{org.pan || tx.notEntered}</dd>
          </div>
        </dl>
        <p className="muted small span-2">
          {tx.deductorFromOrg} <Link to={paths.adminSettingsOrganisation}>{tx.deductorFromOrgLink}</Link>.
        </p>
        <TextField name="deductor.address" label={tx.address} value={d.address} onChange={(address) => setD({ ...d, address })} />
        <TextField name="deductor.responsible" label={tx.responsible} value={d.responsible} onChange={(responsible) => setD({ ...d, responsible })} />
        <TextField name="deductor.designation" label={tx.designation} value={d.designation} onChange={(designation) => setD({ ...d, designation })} />
      </fieldset>
      {/* Each control is disabled rather than the fieldset: checkers (axe) count everything inside a disabled fieldset as
          disabled, the table's scrolling box too, so it would seem out of keyboard reach while it is not. */}
      <fieldset>
        <legend>{tx.sectionsTitle}</legend>
        <p className="muted small">{tx.sectionsIntro}</p>
        <p className="muted small">{tx.tagsHint}</p>
        <TableWrap label={tx.sectionsTitle} cards={false}>
          <table className="table table-inputs">
            <thead>
              <tr>
                <th scope="col">{c.code}</th>
                <th scope="col">{c.name}</th>
                <th scope="col">{c.rate}</th>
                <th scope="col">{c.individual}</th>
                <th scope="col">{c.noPan}</th>
                <th scope="col">{c.perPayment}</th>
                <th scope="col">{c.perYear}</th>
                <th scope="col">{c.perMonth}</th>
                <th scope="col">{c.tags}</th>
                <th scope="col">{c.active}</th>
                <th scope="col">
                  <span className="sr-only">{tx.removeSection('')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const who = r.code || String(i + 1);
                const input = (k: 'code' | 'name' | 'rate' | 'individual' | 'noPan' | 'perPayment' | 'perYear' | 'perMonth' | 'tags', label: string, size: number) => (
                  <input aria-label={`${label}: ${who}`} size={size} value={r[k]} disabled={locked} aria-invalid={touched && badRows[i]} onChange={(e) => setRow(i, { [k]: e.target.value })} />
                );
                return (
                  <tr key={i}>
                    <td>{input('code', c.code, 7)}</td>
                    <td>
                      {input('name', c.name, 22)}
                      <label className="check small">
                        <input type="checkbox" checked={r.aboveOnly} disabled={locked} onChange={(e) => setRow(i, { aboveOnly: e.target.checked })} /> {tx.aboveOnly}
                      </label>
                      <label className="check small">
                        <input type="checkbox" checked={r.nri} disabled={locked} onChange={(e) => setRow(i, { nri: e.target.checked })} /> {tx.nri}
                      </label>
                      {touched && badRows[i] && (
                        <span className="field-error" role="alert">
                          {tx.sectionError}
                        </span>
                      )}
                    </td>
                    <td>{input('rate', c.rate, 4)}</td>
                    <td>{input('individual', c.individual, 4)}</td>
                    <td>{input('noPan', c.noPan, 4)}</td>
                    <td>{input('perPayment', c.perPayment, 8)}</td>
                    <td>{input('perYear', c.perYear, 9)}</td>
                    <td>{input('perMonth', c.perMonth, 8)}</td>
                    <td>{input('tags', c.tags, 16)}</td>
                    <td>
                      <input type="checkbox" aria-label={`${c.active}: ${who}`} checked={r.active} disabled={locked} onChange={(e) => setRow(i, { active: e.target.checked })} />
                    </td>
                    <td>
                      <button type="button" className="btn btn-text" disabled={locked || rows.length < 2} onClick={() => setRows((was) => was.filter((_, j) => j !== i))}>
                        {tx.removeSection(r.code)}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
        <div className="row">
          <button type="button" className="btn" disabled={locked} onClick={() => setRows((was) => [...was, BLANK])}>
            {tx.addSection}
          </button>
          <button type="button" className="btn btn-text" disabled={locked} onClick={() => setRows(defaults.map(rowOf))}>
            {tx.resetSections}
          </button>
        </div>
      </fieldset>
      <FormError error={error} />
      {canManage && (
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {tx.settingsSave}
        </button>
      )}
    </Form>
  );
}

export function TdsSettingsTab({ orgId, onDone }: { orgId: string; onDone: (note: string) => void }) {
  const got = useAsync(() => tdsSettings(orgId), [orgId]);
  if (got.loading && !got.data) return <SkeletonRows rows={4} />;
  if (got.error || !got.data) return <ErrorState message={got.error ?? ''} onRetry={got.reload} />;
  return (
    <SettingsForm
      orgId={orgId}
      settings={got.data.settings}
      defaults={got.data.defaults}
      canManage={got.data.canManage}
      onDone={(n) => {
        got.reload();
        onDone(n);
      }}
    />
  );
}

/** Master Control → TDS (D95): the same settings as the TDS page's Settings tab, beside the organisation's others. */
export function TdsSettingsPage() {
  const { org } = useWorkspace();
  const [note, setNote] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{tx.settingsTitle}</PageTitle>
      </header>
      {note && <Notice tone="ok">{note}</Notice>}
      <TdsSettingsTab orgId={org.id} onDone={setNote} />
    </>
  );
}
