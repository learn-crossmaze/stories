import { type FormEvent, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { branchScope, can } from '../../auth/claims';
import { command } from '../../data/api';
import { CONDITIONS, type Condition, COPY_STATUSES, type CopyStatus, label } from '../../data/common';
import {
  type Copy,
  copiesReceivedBetween,
  copyEvents,
  type CopyWhereabouts,
  findCopy,
  getCopies,
  getCopy,
  listCopies,
  listLocations,
  locateCopy,
  searchCopiesByTitle,
  unshelvedCount,
  RECEIVED_LIMIT,
} from '../../data/inventory';
import { getBook } from '../../data/catalogue';
import { BookCover } from '../../shared/BookCover';
import { PageTitle } from '../../shared/pageTitle';
import { QrCode } from '../../shared/QrCode';
import { oneOf, remember } from '../../shared/remember';
import { useDebounced } from '../../shared/useDebounced';
import { usePagedQuery } from '../../shared/usePagedQuery';
import { useAsync } from '../../shared/useAsync';
import { money, when } from '../../shared/format';
import { todayIST } from '../../shared/dates';
import { paths } from '../../paths';
import { t } from '../../strings';
import { EmptyState, ErrorState, Icon, SkeletonRows, TableWrap } from '../../shared/ui';
import { ConfirmWithReason, Dialog, DialogActions, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { ListScope, NeedBranch, Notice, QrTag, ScanInput } from '../components/kit';
import { lt } from '../../strings/library';
import { useWorkspace } from '../Workspace';
import { CopyStatusBadge } from '../components/statusBadges';
import { DeleteRecordButton } from '../components/DeleteRecord';
import { type LabelData, LABELS_IN_LINK, labelsLink } from '../components/labelsLink';
import { BulkMenu, ChooseAll, useRowChoice } from '../components/ActionMenu';
import { rc } from '../../strings/records';
import type { Sheet } from '../../shared/xlsx';
import { ft } from '../../strings/files';
import { ExportMenu } from '../components/ExportMenu';
import { collectPages, exportName } from '../exports';

export { CopyStatusBadge } from '../components/statusBadges';

/** Copies as a sheet: code, barcode, title, status, condition, shelf (by its code) and loans so far. */
export function copySheet(copies: Copy[], shelfCode: (locationId: string) => string | undefined): Sheet {
  return {
    name: lt.inventoryTitle,
    rows: [
      [ft.copyCode, ft.barcode, ft.title, ft.status, ft.condition, ft.shelf, ft.loans],
      ...copies.map((c) => [
        c.code,
        c.barcode,
        c.bookTitle,
        label(c.status),
        label(c.condition),
        c.locationId ? (shelfCode(c.locationId) ?? '') : c.status === 'AVAILABLE' ? ft.notShelved : '',
        c.lifetimeLoans,
      ]),
    ],
  };
}

function LocationDialog({ orgId, branchId, onClose, onSaved }: { orgId: string; branchId: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ code: '', label: '', kind: 'SHELF' as 'SHELF' | 'DISPLAY' | 'DESK' | 'BACKROOM' });
  const { busy, error, submit } = useSubmit(async () => {
    await command('locations-create', { orgId, branchId, ...f, code: f.code.trim() });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={lt.newLocation} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        <TextField label={lt.code} value={f.code} onChange={(code) => setF({ ...f, code })} hint={`e.g. A-03-2. ${lt.locationCodeAuto}`} />
        <TextField label={lt.labelText} value={f.label} onChange={(l) => setF({ ...f, label: l })} hint="e.g. Children · bay 3 · shelf 2" />
        <SelectField
          label={lt.kind}
          value={f.kind}
          onChange={(kind) => setF({ ...f, kind })}
          options={['SHELF', 'DISPLAY', 'DESK', 'BACKROOM'].map((k) => ({ value: k as typeof f.kind, label: label(k) }))}
        />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.create} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

function BranchInventory({ orgId, branchId }: { orgId: string; branchId: string }) {
  const { claims } = useAuth();
  const { branchName } = useWorkspace();
  const navigate = useNavigate();
  const [status, setStatus] = useState<CopyStatus | ''>('');
  const [q, setQ] = useState('');
  const title = useDebounced(q.trim());
  const searching = title.length >= 2;
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<CopyWhereabouts | null>(null);
  const locations = useAsync(() => listLocations(orgId, branchId), [orgId, branchId]);
  const [newLoc, setNewLoc] = useState(false);
  const manage = can(claims, 'copies.manage', orgId, branchId);

  // Title search: every matching copy at once, filtered by status here.
  const titleMatches = async () => {
    const found = await searchCopiesByTitle(orgId, branchId, title);
    return status ? found.filter((c) => c.status === status) : found;
  };
  const list = usePagedQuery<Copy>(async (after) => (searching ? { items: await titleMatches() } : listCopies(orgId, branchId, status, after)), [orgId, branchId, status, title]);
  const copies = list.items;
  // Every copy the search and the status match, not only the pages loaded so far; shelves by their codes.
  const exportCopies = async () => {
    const [{ items, capped }, shelves] = await Promise.all([
      searching ? titleMatches().then((items) => ({ items, capped: false })) : collectPages<Copy>((after, size) => listCopies(orgId, branchId, status, after, size)),
      locations.data ?? listLocations(orgId, branchId),
    ]);
    const codes = new Map(shelves.map((l) => [l.id, l.code]));
    return { baseName: exportName('copies', branchName(branchId), status && label(status)), sheet: copySheet(items, (id) => codes.get(id)), capped };
  };

  const locName = (id: string | null) => (id ? (locations.data?.find((l) => l.id === id)?.code ?? '—') : '—');
  const shelves = (locations.data ?? []).filter((l) => l.status === 'ACTIVE');
  // Bulk actions on the copies chosen with the tick boxes: their labels, on the label sheet.
  const choice = useRowChoice(copies);
  const bulkActions = [
    {
      key: 'labels',
      label: lt.printLabels,
      icon: 'print' as const,
      onSelect: () => {
        const link = labelsLink(choice.rows.map((c) => ({ id: c.id, barcode: c.barcode, title: c.bookTitle, locationId: c.locationId })));
        void navigate(link.to, { state: link.state });
      },
    },
  ];

  return (
    <>
      <div className="toolbar">
        <ScanInput
          label={lt.findCopy}
          onScan={async (v) => {
            setScanMsg(null);
            setElsewhere(null);
            const c = await findCopy(orgId, branchId, v);
            // The copy just read goes along, so its page paints at once (CopyDetailPage).
            if (c) return navigate(paths.adminCopy(c.id), { state: { copy: c } });
            // Not here: find which branch holds it (staff can't open other branches' copies directly).
            try {
              const w = await locateCopy(orgId, v);
              if (w?.canOpen) navigate(paths.adminCopy(w.copyId));
              else if (w) setElsewhere(w);
              else setScanMsg(lt.copyNotFound);
            } catch (e) {
              console.warn('locate copy', e);
              setScanMsg(lt.copyNotFound);
            }
          }}
        />
        <input className="search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={lt.searchCopiesByTitle} aria-label={lt.searchCopiesByTitle} />
        <select value={status} onChange={(e) => setStatus(e.target.value as CopyStatus | '')} aria-label={lt.status}>
          <option value="">{lt.allStatuses}</option>
          {COPY_STATUSES.map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </select>
        {copies.length > 0 && (
          <div className="list-actions">
            <BulkMenu count={choice.rows.length} noneChosen={rc.noneCopies} actions={bulkActions} />
            <ExportMenu what={lt.inventoryTitle} build={exportCopies} />
          </div>
        )}
      </div>
      {scanMsg && <Notice tone="warn">{scanMsg}</Notice>}
      {elsewhere && (
        <Notice tone="ok">
          {lt.copyElsewhere(elsewhere.code, elsewhere.bookTitle, elsewhere.currentBranchName, label(elsewhere.status))} <Link to={paths.adminBook(elsewhere.bookId)}>{lt.viewBook}</Link>
        </Notice>
      )}
      {copies.length > 0 && <ListScope count={copies.length} what={lt.copiesShown} where={branchName(branchId)} more={list.hasMore} />}
      {list.error && copies.length === 0 ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : list.loading && copies.length === 0 ? (
        <SkeletonRows rows={6} />
      ) : copies.length === 0 ? (
        <EmptyState icon="shelves" title={searching ? lt.noCopiesMatch(title) : lt.copiesEmpty} message="" />
      ) : (
        <>
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col" className="choose-col">
                    <ChooseAll choice={choice} label={rc.chooseAllShown} />
                  </th>
                  <th scope="col">{lt.copy}</th>
                  <th scope="col">{lt.title}</th>
                  <th scope="col">{lt.status}</th>
                  <th scope="col">{lt.condition}</th>
                  <th scope="col">{lt.location}</th>
                </tr>
              </thead>
              <tbody>
                {copies.map((c) => (
                  <tr key={c.id}>
                    <td className="choose-col">
                      <input type="checkbox" checked={choice.has(c.id)} onChange={() => choice.toggle(c.id)} aria-label={rc.choose(c.code)} />
                    </td>
                    <td className="nowrap">
                      <Link to={paths.adminCopy(c.id)} state={{ copy: c }} className="mono">
                        {c.code}
                      </Link>
                    </td>
                    <td>
                      <Link to={paths.adminBook(c.bookId)}>{c.bookTitle}</Link>
                    </td>
                    <td>
                      <CopyStatusBadge status={c.status} />
                    </td>
                    <td>{label(c.condition)}</td>
                    {c.locationId || c.status !== 'AVAILABLE' ? <td className="mono">{locName(c.locationId)}</td> : <td className="muted">{lt.unshelved}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {list.error && (
            <p className="form-error" role="alert">
              {list.error}
            </p>
          )}
          {list.hasMore && (
            <button type="button" className="btn btn-outlined load-more" disabled={list.loading} onClick={list.loadMore}>
              {list.loading ? t.loading : t.loadMore}
            </button>
          )}
        </>
      )}

      <section className="section">
        <div className="page-header-row">
          <h2>{lt.locations}</h2>
          <div className="row">
            {/* A label per shelf, holding its code: scanned on Shelve books, it picks the shelf. */}
            {shelves.length > 0 && (
              <Link className="btn btn-text" to={paths.adminLabels} state={{ labels: shelves.map((l): LabelData => ({ barcode: l.code, title: l.label })) }}>
                {lt.shelfLabels}
              </Link>
            )}
            {manage && (
              <button type="button" className="btn btn-outlined" onClick={() => setNewLoc(true)}>
                <Icon name="plus" /> {lt.newLocation}
              </button>
            )}
          </div>
        </div>
        {!locations.data?.length ? (
          <p className="muted">{lt.refEmpty}</p>
        ) : (
          <ul className="chips">
            {shelves.map((l) => (
              <li key={l.id}>
                <span className="mono">{l.code}</span> {l.label}
              </li>
            ))}
          </ul>
        )}
      </section>
      {newLoc && <LocationDialog orgId={orgId} branchId={branchId} onClose={() => setNewLoc(false)} onSaved={locations.reload} />}
    </>
  );
}

export function InventoryPage() {
  const { org, branch } = useWorkspace();
  const { claims } = useAuth();
  const canReceive = !!org && !!branch && can(claims, 'copies.manage', org.id, branch.id);
  const unshelved = useAsync(() => (org && branch && canReceive ? unshelvedCount(org.id, branch.id) : Promise.resolve(0)), [org?.id, branch?.id, canReceive]);
  return (
    <>
      <header className="page-header page-header-row">
        <PageTitle>{lt.inventoryTitle}</PageTitle>
        {canReceive && (
          <div className="row">
            <Link className="btn btn-text" to={`${paths.adminLabels}?from=${todayIST()}&to=${todayIST()}`}>
              <Icon name="print" /> {lt.labelsNewStock}
            </Link>
            <Link className="btn btn-outlined" to={paths.adminShelve}>
              <Icon name="shelves" /> {lt.shelveButton(unshelved.data ?? 0)}
            </Link>
            <Link className="btn btn-filled" to={paths.adminBooksBulk}>
              <Icon name="plus" /> {lt.bulkNav}
            </Link>
          </div>
        )}
      </header>
      <NeedBranch>{(branchId) => org && <BranchInventory orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}

// ------------------------------------------------------------------ copy detail

type Action = 'inspect' | 'repair' | 'move' | 'condition' | 'lost' | 'found' | 'retire';

interface ConditionValues {
  condition: Condition;
  note: string;
  outcome: 'PASS' | 'DAMAGED';
  locationId: string;
}

function ConditionDialog({
  title,
  onClose,
  run,
  showOutcome,
  locations,
  initial,
  unchanged,
}: {
  title: string;
  onClose: () => void;
  run: (v: ConditionValues) => Promise<void>;
  showOutcome?: boolean;
  locations?: { value: string; label: string }[];
  /** What the copy has now, to start from (GOOD and no shelf otherwise). */
  initial?: { condition?: Condition; locationId?: string };
  /** Nothing to save as it stands (a move to the shelf the copy is on). */
  unchanged?: (v: ConditionValues) => boolean;
}) {
  const [v, setV] = useState<ConditionValues>({ condition: initial?.condition ?? 'GOOD', note: '', outcome: 'PASS', locationId: initial?.locationId ?? '' });
  const { busy, error, submit } = useSubmit(() => run(v).then(onClose));
  return (
    <Dialog title={title} onClose={onClose} busy={busy}>
      <form onSubmit={submit} noValidate>
        {showOutcome && (
          <SelectField
            label={lt.inspect}
            value={v.outcome}
            onChange={(outcome) => setV({ ...v, outcome })}
            options={[
              { value: 'PASS', label: lt.passInspection },
              { value: 'DAMAGED', label: lt.failInspection },
            ]}
          />
        )}
        {locations ? (
          <SelectField label={lt.location} value={v.locationId} onChange={(locationId) => setV({ ...v, locationId })} options={[{ value: '', label: lt.noLocation }, ...locations]} />
        ) : (
          <SelectField label={lt.condition} value={v.condition} onChange={(condition) => setV({ ...v, condition })} options={CONDITIONS.map((c) => ({ value: c, label: label(c) }))} />
        )}
        {!locations && <TextField label={lt.note} value={v.note} onChange={(note) => setV({ ...v, note })} />}
        <FormError error={error} />
        <DialogActions busy={busy} disabled={unchanged?.(v)} submitLabel={t.save} onCancel={onClose} />
      </form>
    </Dialog>
  );
}

export function CopyDetailPage() {
  const { copyId = '' } = useParams();
  const { claims } = useAuth();
  const { org, branchName } = useWorkspace();
  const orgId = org?.id ?? '';
  const copy = useAsync(() => (orgId ? getCopy(orgId, copyId) : Promise.resolve(null)), [orgId, copyId]);
  const events = useAsync(() => (orgId ? copyEvents(orgId, copyId) : Promise.resolve([])), [orgId, copyId]);
  // Opened from a scan or a list row, the copy read there shows while this page reads it afresh: only then, and
  // only for this copy (history keeps the state through Back, Forward and a reload, so it can be hours old).
  const seed = (useLocation().state as { copy?: Copy } | null)?.copy;
  const c = !copy.loading ? copy.data : seed?.id === copyId ? seed : undefined;
  const locations = useAsync(() => (orgId && c ? listLocations(orgId, c.currentBranchId) : Promise.resolve([])), [orgId, c?.currentBranchId]);
  // The title's cover and authors (a generated cover when there is no photo).
  const book = useAsync(() => (c ? getBook(c.bookId) : Promise.resolve(null)), [c?.bookId]);
  const authors = book.data?.authorNames?.join(', ') ?? '';
  const [action, setAction] = useState<Action | null>(null);
  const navigate = useNavigate();

  if (copy.loading && !c) return <SkeletonRows rows={4} />;
  if (copy.error) return <ErrorState message={copy.error} onRetry={copy.reload} />;
  if (!c) return <EmptyState page icon="shelves" title={t.notFoundTitle} message="" />;
  const refresh = () => {
    copy.reload();
    events.reload();
  };
  const manage = can(claims, 'copies.manage', orgId, c.currentBranchId);
  const writeOff = can(claims, 'copies.writeOff', orgId, c.currentBranchId);
  const act = (name: string, body: Record<string, unknown>) => command(name, { orgId, copyId: c.id, ...body }).then(refresh);
  const buttons: [Action, string, boolean][] = [
    ['inspect', lt.inspect, manage && c.status === 'UNDER_INSPECTION'],
    ['repair', lt.repair, manage && c.status === 'DAMAGED'],
    ['move', lt.relocate, manage && ['AVAILABLE', 'RESERVED', 'DAMAGED', 'UNDER_INSPECTION'].includes(c.status)],
    ['condition', lt.recordCondition, manage && ['AVAILABLE', 'RESERVED', 'UNDER_INSPECTION', 'DAMAGED'].includes(c.status)],
    ['found', lt.found, manage && c.status === 'LOST'],
    ['lost', lt.markLost, writeOff && ['AVAILABLE', 'DAMAGED'].includes(c.status)],
    ['retire', lt.retire, writeOff && ['AVAILABLE', 'DAMAGED', 'LOST'].includes(c.status)],
  ];
  const locOptions = (locations.data ?? []).filter((l) => l.status === 'ACTIVE').map((l) => ({ value: l.id, label: `${l.code} · ${l.label}` }));

  return (
    <>
      <p className="breadcrumb">
        <Link to={paths.adminInventory}>{lt.inventoryTitle}</Link> / <span className="mono">{c.code}</span>
      </p>
      <section className="card copy-card">
        <div className="copy-summary">
          <div className="copy-main">
            <header className="copy-head">
              <PageTitle className="mono">{c.code}</PageTitle>
              <p className="copy-title">
                <Link to={paths.adminBook(c.bookId)}>{c.bookTitle}</Link>
              </p>
              {authors && <p className="muted">{authors}</p>}
              <CopyStatusBadge status={c.status} />
            </header>
            <dl className="facts">
              <dt>{lt.condition}</dt>
              <dd>{label(c.condition)}</dd>
              <dt>{lt.currentlyAt}</dt>
              <dd>
                {branchName(c.currentBranchId)} · <span className="mono">{locOptions.find((l) => l.value === c.locationId)?.label ?? lt.noLocation}</span>
              </dd>
              <dt>{lt.owner}</dt>
              <dd>{branchName(c.owningBranchId)}</dd>
              <dt>{lt.cost.replace(' per copy (₹)', '')}</dt>
              <dd>{money(c.acquisitionCostMinor)}</dd>
              <dt>{lt.loans}</dt>
              <dd>{c.lifetimeLoans}</dd>
            </dl>
          </div>
          <div className="copy-media">
            <BookCover title={c.bookTitle} author={authors} seed={c.bookId} url={book.data?.coverUrl} size="lg" />
            <QrTag value={c.barcode} code={c.barcode} title={c.bookTitle} className="qr-tag-card qr-tag-large" />
          </div>
        </div>
        <div className="row">
          {buttons
            .filter(([, , show]) => show)
            .map(([a, text]) => (
              // Held while the copy shown is the one carried here: a form opened then would start from what the copy was.
              <button key={a} type="button" className={`btn ${a === 'retire' || a === 'lost' ? 'btn-text' : 'btn-outlined'}`} disabled={copy.loading} onClick={() => setAction(a)}>
                {text}
              </button>
            ))}
          {/* Super Admins: a copy added by mistake that was never lent, held or sent anywhere. */}
          <DeleteRecordButton kind="copy" orgId={orgId} recordId={c.id} branchId={c.owningBranchId} onDeleted={() => void navigate(paths.adminInventory, { replace: true })} />
        </div>
      </section>

      <section className="section">
        <h2>{lt.history}</h2>
        {events.loading ? (
          <SkeletonRows rows={3} />
        ) : (
          <ol className="timeline">
            {(events.data ?? []).map((e) => (
              <li key={e.id}>
                <span className="timeline-when">{when(e.at)}</span>
                <span className="timeline-what">
                  <strong>{label(e.type)}</strong>
                  {e.fromStatus !== e.toStatus && (
                    <span className="muted">
                      {' '}
                      {e.fromStatus ? `${label(e.fromStatus)} → ` : ''}
                      {label(e.toStatus)}
                    </span>
                  )}
                  {e.note && <span className="muted"> · {e.note}</span>}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {action === 'inspect' && (
        <ConditionDialog
          title={lt.inspect}
          showOutcome
          initial={{ condition: c.condition }}
          onClose={() => setAction(null)}
          run={(v) => act('copies-inspect', { outcome: v.outcome, condition: v.condition, note: v.note })}
        />
      )}
      {action === 'repair' && <ConditionDialog title={lt.repair} onClose={() => setAction(null)} run={(v) => act('copies-repair', { condition: v.condition, note: v.note })} />}
      {action === 'condition' && (
        <ConditionDialog
          title={lt.recordCondition}
          initial={{ condition: c.condition }}
          onClose={() => setAction(null)}
          run={(v) => act('copies-recordCondition', { condition: v.condition, note: v.note })}
        />
      )}
      {/* Opens once the shelves are read, so it starts on the copy's own shelf (one since archived is not in the list). */}
      {action === 'move' && !locations.loading && (
        <ConditionDialog
          title={lt.relocate}
          locations={locOptions}
          initial={{ locationId: locOptions.some((l) => l.value === c.locationId) ? (c.locationId ?? '') : '' }}
          unchanged={(v) => (v.locationId || null) === (c.locationId ?? null)}
          onClose={() => setAction(null)}
          run={(v) => act('copies-relocate', { locationId: v.locationId || null })}
        />
      )}
      {action === 'found' && <ConditionDialog title={lt.found} onClose={() => setAction(null)} run={(v) => act('copies-found', { note: v.note })} />}
      {action === 'lost' && (
        <ConfirmWithReason
          title={lt.lostTitle(c.code)}
          body={lt.lostBody}
          confirmLabel={lt.markLost}
          onClose={() => setAction(null)}
          onConfirm={(reason) => act('copies-markLost', { reason }).then(() => setAction(null))}
        />
      )}
      {action === 'retire' && (
        <ConfirmWithReason
          title={lt.retireTitle(c.code)}
          body={lt.retireBody}
          confirmLabel={lt.retire}
          onClose={() => setAction(null)}
          onConfirm={(reason) => act('copies-retire', { reason }).then(() => setAction(null))}
        />
      )}
    </>
  );
}

// ------------------------------------------------------------------ labels

export { type LabelData, LABELS_IN_LINK, labelsLink } from '../components/labelsLink';

/**
 * The label sizes on offer: an A4 sheet of 24 stickers, or one label per page on a 4-inch (100 mm) thermal label
 * printer such as the Shreyans 4-inch thermal transfer printer, in the roll sizes sold for it.
 */
export const LABEL_FORMATS = ['100x50', '100x75', '100x100', '100x150', 'a4'] as const;
export type LabelFormat = (typeof LABEL_FORMATS)[number];
/** Page size for the print dialog and labels per page. */
const FORMAT_PAGE: Record<LabelFormat, { page: string; perPage: number }> = {
  '100x50': { page: '100mm 50mm; margin: 0', perPage: 1 },
  '100x75': { page: '100mm 75mm; margin: 0', perPage: 1 },
  '100x100': { page: '100mm 100mm; margin: 0', perPage: 1 },
  '100x150': { page: '100mm 150mm; margin: 0', perPage: 1 },
  a4: { page: 'A4; margin: 10mm 7mm', perPage: 24 },
};
const formatKey = remember.key('labelFormat');

const handedLabels = (state: unknown): LabelData[] | null => {
  const list = (state as { labels?: unknown } | null)?.labels;
  const ok = Array.isArray(list) && list.length > 0 && list.every((l: unknown) => !!l && typeof (l as LabelData).barcode === 'string' && typeof (l as LabelData).title === 'string');
  return ok ? (list as LabelData[]) : null;
};

/** One label: the QR code (it holds the copy's barcode), the copy's number, its shelf number and the book's title. */
function PrintedLabel({ l, shelf, format }: { l: LabelData; shelf: string | null; format: LabelFormat }) {
  if (format === 'a4') {
    return (
      <div className="label">
        <QrTag value={l.barcode} code={l.barcode} title={shelf ? `${lt.labelShelf(shelf)} · ${l.title}` : l.title} brand={t.appTitle} className="qr-tag-label" />
      </div>
    );
  }
  return (
    <div className={`label-big label-${format}`}>
      <QrCode value={l.barcode} className="label-big-qr" />
      <div className="label-big-text">
        <span className="label-big-code">{l.barcode}</span>
        {shelf && <span className="label-big-shelf">{lt.labelShelf(shelf)}</span>}
        <span className="label-big-title">{l.title}</span>
        <span className="label-big-brand">{t.appTitle}</span>
      </div>
    </div>
  );
}

/**
 * Printable labels, in the size chosen (remembered in this browser): an A4 sheet of 24, or one 4-inch label per
 * page for label printers. The labels come with the link that led here (`labelsLink`); opened any other way, the
 * copies in ?copies=id,id,… are read (the first 120). Shelf numbers come from this branch's shelves.
 */
export function LabelsPage() {
  const [params] = useSearchParams();
  const { org, branch } = useWorkspace();
  const navigate = useNavigate();
  const handed = handedLabels(useLocation().state);
  const ids = handed ? [] : (params.get('copies') ?? '').split(',').filter(Boolean).slice(0, LABELS_IN_LINK);
  // New stock received between two dates (?from=&to=), when no list was handed over.
  const isDay = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const range = !handed && !ids.length && isDay(params.get('from')) && isDay(params.get('to')) ? { from: params.get('from')!, to: params.get('to')! } : null;
  const [from, setFrom] = useState(range?.from ?? todayIST());
  const [to, setTo] = useState(range?.to ?? todayIST());
  const byDate = useAsync(async () => (org && branch && range ? copiesReceivedBetween(org.id, branch.id, range.from, range.to) : null), [org?.id, branch?.id, range?.from, range?.to]);
  const showRange = (e: FormEvent) => {
    e.preventDefault();
    const [a, b] = from <= to ? [from, to] : [to, from];
    navigate(`${paths.adminLabels}?from=${a}&to=${b}`);
  };
  const [format, setFormat] = useState<LabelFormat>(() => remember.get(formatKey, '100x50', oneOf(LABEL_FORMATS)));
  // Org-wide staff read the copies wherever they are; others list the copies at the branch they work at, the
  // query the rules allow them (a copy since moved elsewhere is left out and counted as missing).
  const { claims } = useAuth();
  const atBranch = org && branchScope(claims, org.id) !== 'ALL' ? (branch?.id ?? null) : undefined;
  const read = useAsync(async () => {
    if (!org || !ids.length || atBranch === null) return { labels: [] as LabelData[], missing: ids.length };
    // Thirty to a read; a copy that can't be read must not blank the whole sheet.
    const copies = await getCopies(org.id, ids, atBranch);
    const found = ids.flatMap((id) => {
      const c = copies.get(id);
      return c ? [{ barcode: c.barcode, title: c.bookTitle, locationId: c.locationId }] : [];
    });
    return { labels: found, missing: ids.length - found.length };
  }, [org?.id, ids.join(','), atBranch]);
  const fromRange = byDate.data?.map((c): LabelData => ({ barcode: c.barcode, title: c.bookTitle, locationId: c.locationId })) ?? null;
  const labels = handed ?? fromRange ?? read.data?.labels ?? [];
  const loading = !handed && (range ? byDate.loading : read.loading);
  const failed = !handed && (range ? byDate.error : read.error);
  const wantsShelves = labels.some((l) => l.locationId);
  // The shelf numbers: one read of this branch's shelves, only when a label stands on one. A label without a
  // known shelf is printed without the line.
  const shelves = useAsync(
    async () => (org && branch && wantsShelves ? new Map((await listLocations(org.id, branch.id)).map((s) => [s.id, s.code])) : new Map<string, string>()),
    [org?.id, branch?.id, wantsShelves],
  );
  // The print dialog takes its paper size from the page rule, which must match the label size chosen.
  useEffect(() => {
    const style = document.createElement('style');
    style.textContent = `@media print { @page { size: ${FORMAT_PAGE[format].page}; } }`;
    document.head.appendChild(style);
    return () => style.remove();
  }, [format]);
  const choose = (f: LabelFormat) => {
    setFormat(f);
    remember.set(formatKey, f);
  };
  const pages = Math.ceil(labels.length / FORMAT_PAGE[format].perPage);
  return (
    <>
      <header className="page-header page-header-row no-print">
        <div>
          <PageTitle>{lt.labelsTitle}</PageTitle>
          <p className="muted">
            {lt.labelFormatHint[format]} {!loading && labels.length > 0 && lt.labelsCount(labels.length, pages, format === 'a4')}
          </p>
        </div>
        <button type="button" className="btn btn-filled" disabled={!labels.length || (wantsShelves && shelves.loading)} onClick={() => window.print()}>
          <Icon name="print" /> {lt.print}
        </button>
      </header>
      {!handed && !ids.length && (
        <form className="card label-range no-print" onSubmit={showRange}>
          <h2 className="h-section">{lt.labelsByDate}</h2>
          <p className="muted">{lt.labelsByDateHint}</p>
          <div className="row">
            <label className="field">
              <span>{lt.labelsFrom}</span>
              <input type="date" value={from} max={todayIST()} onChange={(e) => setFrom(e.target.value)} required />
            </label>
            <label className="field">
              <span>{lt.labelsTo}</span>
              <input type="date" value={to} max={todayIST()} onChange={(e) => setTo(e.target.value)} required />
            </label>
            <button type="submit" className="btn btn-outlined" disabled={!branch}>
              {lt.labelsShow}
            </button>
          </div>
          {range && byDate.data && byDate.data.length >= RECEIVED_LIMIT && <Notice tone="warn">{lt.labelsTooMany(RECEIVED_LIMIT)}</Notice>}
        </form>
      )}
      <fieldset className="label-formats no-print">
        <legend>{lt.labelSize}</legend>
        {LABEL_FORMATS.map((f) => (
          <label key={f} className={`label-format${format === f ? ' is-on' : ''}`}>
            <input type="radio" name="label-format" value={f} checked={format === f} onChange={() => choose(f)} />
            <span className="label-format-name">{lt.labelFormatName[f]}</span>
            <span className="label-format-what">{lt.labelFormatWhat[f]}</span>
          </label>
        ))}
      </fieldset>
      {loading ? (
        <SkeletonRows rows={3} />
      ) : failed ? (
        <ErrorState message={failed} onRetry={range ? byDate.reload : read.reload} />
      ) : labels.length === 0 ? (
        range ? (
          <EmptyState icon="print" title={lt.labelsNoneInRange} message="" />
        ) : null
      ) : (
        <>
          {!handed && !range && !!read.data?.missing && (
            <div className="no-print">
              <Notice tone="warn">{lt.labelsMissing(read.data.missing)}</Notice>
            </div>
          )}
          <div className={format === 'a4' ? 'label-sheet' : 'label-roll'}>
            {labels.map((l) => (
              <PrintedLabel key={l.barcode} l={l} format={format} shelf={(l.locationId && shelves.data?.get(l.locationId)) || null} />
            ))}
          </div>
        </>
      )}
    </>
  );
}
