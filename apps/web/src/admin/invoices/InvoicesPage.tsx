// Cash and bills → Tax invoices (docs/INVOICES.md §4–§7): a month's GST tax invoices and credit notes at a branch (or
// every branch), each opened as its PDF; and, for those who see invoices for all branches, the monthly GST summary
// with its export (the B2C totals per rate and place of supply, after credit notes, and the credit notes). Server:
// functions/src/invoices/documents.ts.
import { useId, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { type DocumentType, gstSummary, type GstSummary, invoiceSettings, listTaxDocuments, openInvoice, type TaxDocument } from '../../data/invoices';
import { paths } from '../../paths';
import { monthIST } from '../../shared/dates';
import { money } from '../../shared/format';
import { stateName } from '../../shared/states';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import type { Sheet } from '../../shared/xlsx';
import { iv } from '../../strings/invoices';
import { FormError, SelectField, useAction } from '../components/Dialog';
import { ExportMenu } from '../components/ExportMenu';
import { Notice, Stat, TabPanel, Tabs } from '../components/kit';
import { exportName, inRupees } from '../exports';
import { useWorkspace } from '../Workspace';

type Tab = 'LIST' | 'SUMMARY';

const place = (code: string) => `${stateName(code)} (${code})`;

/** The month's documents as a sheet, one row each. */
export function documentsSheet(docs: TaxDocument[], branchName: (id: string) => string): Sheet {
  return {
    name: iv.sheetDocuments,
    rows: [
      [iv.colNumber, iv.type, iv.colDate, iv.colGstin, iv.branch, iv.colMember, iv.colPlace, iv.colPlaceFrom, iv.colOf, iv.colTaxable, iv.colCgst, iv.colSgst, iv.colIgst, iv.colTotal],
      ...docs.map((d) => [
        d.number,
        iv.typeOne[d.type],
        d.issuedOn,
        d.gstin,
        branchName(d.branchId),
        `${d.memberName} (${d.memberCode})`,
        place(d.place),
        d.placeFrom ? iv.placeFrom[d.placeFrom] : '',
        d.of?.number ?? '',
        inRupees(d.totals.taxableMinor),
        inRupees(d.totals.cgstMinor),
        inRupees(d.totals.sgstMinor),
        inRupees(d.totals.igstMinor),
        inRupees(d.totals.totalMinor),
      ]),
    ],
  };
}

/** The monthly summary as one sheet: each GSTIN's invoices and credit notes, then its B2C rows, then the credit notes. */
export function summarySheet(s: GstSummary): Sheet {
  const rows: (string | number)[][] = [[iv.colGstin, iv.colLegalName, iv.colWhat, iv.colRate, iv.colPlace, iv.colCount, iv.colTaxable, iv.colCgst, iv.colSgst, iv.colIgst, iv.colTotal]];
  for (const r of s.registrations) {
    for (const [what, t] of [
      [iv.invoicesLine, r.invoices],
      [iv.creditNotesLine, r.creditNotes],
    ] as const)
      rows.push([r.gstin, r.legalName, what, '', '', t.count, inRupees(t.taxableMinor), inRupees(t.cgstMinor), inRupees(t.sgstMinor), inRupees(t.igstMinor), inRupees(t.totalMinor)]);
    for (const b of r.b2c)
      rows.push([
        r.gstin,
        r.legalName,
        iv.b2cTitle,
        iv.ratePercent(b.rateBps),
        place(b.place),
        '',
        inRupees(b.taxableMinor),
        inRupees(b.cgstMinor),
        inRupees(b.sgstMinor),
        inRupees(b.igstMinor),
        inRupees(b.taxableMinor + b.cgstMinor + b.sgstMinor + b.igstMinor),
      ]);
  }
  for (const c of s.creditNotes)
    rows.push([
      c.gstin,
      '',
      `${iv.typeOne.CREDIT_NOTE} ${c.number} (${iv.ofInvoice(c.of?.number ?? '')})`,
      '',
      place(c.place),
      1,
      inRupees(c.totals.taxableMinor),
      inRupees(c.totals.cgstMinor),
      inRupees(c.totals.sgstMinor),
      inRupees(c.totals.igstMinor),
      inRupees(c.totals.totalMinor),
    ]);
  return { name: iv.sheetSummary, rows };
}

function DocumentList({ orgId, month, seesAll }: { orgId: string; month: string; seesAll: boolean }) {
  const { branch, branchName } = useWorkspace();
  const [where, setWhere] = useState<'ALL' | 'BRANCH'>(seesAll ? 'ALL' : 'BRANCH');
  const [type, setType] = useState<DocumentType | ''>('');
  const branchId = where === 'BRANCH' ? (branch?.id ?? null) : null;
  const list = useAsync(() => (where === 'ALL' || branchId ? listTaxDocuments(orgId, month, branchId, type || null) : Promise.resolve(null)), [orgId, month, where, branchId, type]);
  const open = useAction();
  const docs = list.data?.documents ?? [];
  return (
    <>
      <div className="toolbar">
        {seesAll && branch && (
          <SelectField
            label={iv.branch}
            value={where}
            onChange={setWhere}
            options={[
              { value: 'ALL', label: iv.allBranches },
              { value: 'BRANCH', label: branch.name },
            ]}
          />
        )}
        <SelectField
          label={iv.type}
          value={type}
          onChange={setType}
          options={[
            { value: '', label: iv.allTypes },
            { value: 'INVOICE', label: iv.types.INVOICE },
            { value: 'CREDIT_NOTE', label: iv.types.CREDIT_NOTE },
          ]}
        />
        {docs.length > 0 && (
          <div className="list-actions">
            <ExportMenu
              what={iv.invoicesTitle}
              build={() => ({ baseName: exportName('tax-invoices', where === 'ALL' ? 'all' : branch?.name, month), sheet: documentsSheet(docs, branchName), capped: list.data?.more })}
            />
          </div>
        )}
      </div>
      <FormError error={open.error} />
      {list.loading && !list.data ? (
        <SkeletonRows rows={5} />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !docs.length ? (
        <EmptyState icon="sheet" title={iv.empty} message={iv.emptyHint} />
      ) : (
        <>
          {list.data?.more && <Notice tone="warn">{iv.more}</Notice>}
          <TableWrap label={iv.listLabel}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{iv.colNumber}</th>
                  <th scope="col">{iv.colDate}</th>
                  <th scope="col">{iv.colMember}</th>
                  <th scope="col">{iv.colPlace}</th>
                  <th scope="col" className="num">
                    {iv.colTaxable}
                  </th>
                  <th scope="col" className="num">
                    {iv.colCgst} + {iv.colSgst}
                  </th>
                  <th scope="col" className="num">
                    {iv.colIgst}
                  </th>
                  <th scope="col" className="num">
                    {iv.colTotal}
                  </th>
                  <th scope="col">
                    <span className="sr-only">{iv.colActions}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {docs.map((d) => {
                  const sign = d.type === 'CREDIT_NOTE' ? '− ' : '';
                  return (
                    <tr key={d.id}>
                      <td className="mono">
                        {d.number}
                        <div className="small muted">{d.type === 'CREDIT_NOTE' ? iv.ofInvoice(d.of?.number ?? '') : iv.receiptNumber(d.receiptNo)}</div>
                      </td>
                      <td className="nowrap">{d.issuedOn}</td>
                      <td>
                        <Link to={paths.adminMember(d.memberId)}>{d.memberName}</Link>
                        <div className="small muted mono">{d.memberCode}</div>
                      </td>
                      <td>
                        {place(d.place)}
                        {d.placeFrom && d.placeFrom !== 'member' && <div className="small muted">{iv.placeFrom[d.placeFrom]}</div>}
                      </td>
                      <td className="num">
                        {sign}
                        {money(d.totals.taxableMinor)}
                      </td>
                      <td className="num">
                        {sign}
                        {money(d.totals.cgstMinor + d.totals.sgstMinor)}
                      </td>
                      <td className="num">
                        {sign}
                        {money(d.totals.igstMinor)}
                      </td>
                      <td className="num">
                        {sign}
                        {money(d.totals.totalMinor)}
                      </td>
                      <td className="cell-actions">
                        <button
                          type="button"
                          className="btn btn-text"
                          disabled={open.busy}
                          aria-label={d.type === 'CREDIT_NOTE' ? iv.creditNoteOf(d.number) : iv.invoiceOf(d.number)}
                          onClick={() => void open.run(() => openInvoice(orgId, d.id), d.id)}
                        >
                          {open.pending === d.id ? '…' : iv.open}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
    </>
  );
}

function Summary({ orgId, month }: { orgId: string; month: string }) {
  const data = useAsync(() => gstSummary(orgId, month), [orgId, month]);
  const s = data.data;
  if (data.loading && !s) return <SkeletonRows rows={4} />;
  if (data.error || !s) return <ErrorState message={data.error ?? ''} onRetry={data.reload} />;
  if (!s.registrations.length) return <EmptyState icon="sheet" title={iv.summaryEmpty} message={iv.summaryIntro} />;
  return (
    <>
      <p className="muted">{iv.summaryIntro}</p>
      <div className="toolbar">
        <div className="list-actions">
          <ExportMenu what={iv.exportWhat(month)} build={() => ({ baseName: exportName('gst-summary', month), sheet: summarySheet(s) })} />
        </div>
      </div>
      {s.registrations.map((r) => (
        <section key={r.gstin} className="section" aria-labelledby={`gst-${r.gstin}`}>
          <h2 id={`gst-${r.gstin}`}>
            {r.legalName} <span className="mono muted">{r.gstin}</span>
          </h2>
          <div className="stats">
            <Stat label={iv.invoicesLine} value={money(r.invoices.totalMinor)} note={`${r.invoices.count} · ${iv.colTaxable} ${money(r.invoices.taxableMinor)}`} />
            <Stat label={iv.creditNotesLine} value={money(r.creditNotes.totalMinor)} note={`${r.creditNotes.count} · ${iv.colTaxable} ${money(r.creditNotes.taxableMinor)}`} />
          </div>
          <h3>{iv.b2cTitle}</h3>
          <TableWrap label={iv.b2cTitle}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{iv.colRate}</th>
                  <th scope="col">{iv.colPlace}</th>
                  <th scope="col" className="num">
                    {iv.colTaxable}
                  </th>
                  <th scope="col" className="num">
                    {iv.colCgst}
                  </th>
                  <th scope="col" className="num">
                    {iv.colSgst}
                  </th>
                  <th scope="col" className="num">
                    {iv.colIgst}
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.b2c.map((b) => (
                  <tr key={`${b.rateBps}_${b.place}`}>
                    <td>{iv.ratePercent(b.rateBps)}</td>
                    <td>{place(b.place)}</td>
                    <td className="num">{money(b.taxableMinor)}</td>
                    <td className="num">{money(b.cgstMinor)}</td>
                    <td className="num">{money(b.sgstMinor)}</td>
                    <td className="num">{money(b.igstMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </section>
      ))}
      {s.creditNotes.length > 0 && (
        <section className="section" aria-labelledby="gst-credit-notes">
          <h2 id="gst-credit-notes">{iv.creditNotesTitle}</h2>
          <ul className="plain-list">
            {s.creditNotes.map((c) => (
              <li key={c.id}>
                <span className="mono">{c.number}</span>
                <span className="muted small">
                  {c.issuedOn} · {c.memberName} · {iv.ofInvoice(c.of?.number ?? '')} · {money(c.totals.totalMinor)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export function InvoicesPage() {
  const { org } = useWorkspace();
  const { claims } = useAuth();
  const [month, setMonth] = useState(monthIST());
  const [tab, setTab] = useState<Tab>('LIST');
  const tabsId = useId();
  const settings = useAsync(() => (org ? invoiceSettings(org.id) : Promise.resolve(null)), [org?.id]);
  if (!org) return <NoOrgState />;
  const seesAll = branchScope(claims, org.id) === 'ALL' && can(claims, 'invoices.view', org.id);
  const s = settings.data;
  const notOn = s && !s.registration && !Object.keys(s.branches).length;
  return (
    <>
      <header className="page-header">
        <h1>{iv.invoicesTitle}</h1>
        <p className="muted">{iv.invoicesIntro}</p>
      </header>
      {notOn && (
        <Notice tone="warn">
          {iv.notOn} {s.canConfigure && <Link to={paths.adminSettingsInvoices}>{iv.setUp}</Link>}
        </Notice>
      )}
      <div className="toolbar">
        <label className="field-inline">
          {iv.month}
          <input type="month" value={month} max={monthIST()} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
      </div>
      {seesAll ? (
        <>
          <Tabs
            idBase={tabsId}
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'LIST', label: iv.tabList },
              { value: 'SUMMARY', label: iv.tabSummary },
            ]}
          />
          <TabPanel idBase={tabsId} value={tab}>
            {tab === 'LIST' ? <DocumentList orgId={org.id} month={month} seesAll /> : <Summary orgId={org.id} month={month} />}
          </TabPanel>
        </>
      ) : (
        <DocumentList orgId={org.id} month={month} seesAll={false} />
      )}
    </>
  );
}
