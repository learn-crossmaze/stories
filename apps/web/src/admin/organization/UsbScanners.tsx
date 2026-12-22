// Organisation → Devices → USB scanners (docs/DEVICES.md §3): the branch's USB and Bluetooth scanners, listed by hand
// (a scanner types what it reads, as a keyboard would, so StoryMaze can't see it), each with its desk and its asset in
// the register; and "Test a scanner", which shows what a scanner types and says whether it reads QR codes, as every
// member card, staff card and book label needs. Only a code that exists nowhere but in a QR code (the test card on the
// screen, a staff card) shows that: a member number or a copy code may as well be a barcode a 1-D scanner read.
import { type KeyboardEvent, useId, useRef, useState } from 'react';
import { Link } from 'react-router';

import { type Connection, listUsbScanners, recordScannerTest, removeUsbScanner, saveUsbScanner, scannedKind, scannerAssets, type TestResult, type UsbScanner } from '../../data/devices';
import { TEST_CARD } from '../../data/kiosk';
import { paths } from '../../paths';
import { when } from '../../shared/format';
import { Badge, EmptyState, ErrorState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { dv } from '../../strings/devices';
import { MoreMenu } from '../components/ActionMenu';
import { ConfirmWithReason, Dialog, DialogActions, Form, FormError, SelectField, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice, QrCode } from '../components/kit';

const connections = (['USB', 'BLUETOOTH'] as const).map((v) => ({ value: v, label: dv.connections[v] }));
/** A scanner types a whole code in well under this per character; a person typing takes longer. */
const SCANNER_MS_PER_CHAR = 60;

function ScannerDialog({ orgId, branchId, scanner, onClose, onSaved }: { orgId: string; branchId: string; scanner: UsbScanner | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(scanner?.name ?? '');
  const [connection, setConnection] = useState<Connection>(scanner?.connection ?? 'USB');
  const [desk, setDesk] = useState(scanner?.desk ?? '');
  const [model, setModel] = useState(scanner?.model ?? '');
  const [assetId, setAssetId] = useState(scanner?.asset?.assetId ?? '');
  const [touched, setTouched] = useState(false);
  const assets = useAsync(() => scannerAssets(orgId, branchId), [orgId, branchId]);
  const linked = scanner?.asset;
  const assetOptions = [
    { value: '', label: dv.assetNone },
    ...(assets.data ?? []).map((a) => ({ value: a.assetId, label: `${a.tag} · ${a.name}` })),
    // The one linked now, even if it has left the choices (disposed of), so the form shows what is set.
    ...(linked && !(assets.data ?? []).some((a) => a.assetId === linked.assetId) ? [{ value: linked.assetId, label: `${linked.tag} · ${linked.name}` }] : []),
  ];
  const nameError = name.trim().length >= 2 ? undefined : t.required;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (nameError) return;
    await saveUsbScanner(orgId, branchId, { usbScannerId: scanner?.usbScannerId ?? null, name: name.trim(), connection, desk: desk.trim(), model: model.trim(), assetId: assetId || null });
    onSaved();
    onClose();
  });
  return (
    <Dialog title={scanner ? dv.usbEditTitle(scanner.name) : dv.usbAddTitle} onClose={onClose} narrow busy={busy}>
      <Form onSubmit={submit} issues={issues}>
        <TextField label={dv.scannerName} name="name" value={name} onChange={setName} hint={dv.scannerNameHint} error={touched ? nameError : undefined} />
        <SelectField label={dv.connection} name="connection" value={connection} onChange={setConnection} options={connections} />
        <TextField label={dv.desk} name="desk" value={desk} onChange={setDesk} hint={dv.deskHint} />
        <TextField label={dv.model} name="model" value={model} onChange={setModel} hint={dv.modelHint} />
        <SelectField label={dv.asset} name="assetId" value={assetId} onChange={setAssetId} options={assetOptions} hint={dv.assetHint} disabled={assets.loading} />
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={t.save} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}

const testText = (s: UsbScanner) => {
  if (!s.lastTest) return { text: dv.notTested, tone: 'muted' as const };
  return s.lastTest.result === 'READS_QR' ? { text: dv.testReadsQr, tone: 'ok' as const } : { text: dv.testBarcodesOnly, tone: 'warn' as const };
};

/** What the scanner typed in the test box: the text, how fast, whether it pressed Enter, and whether it was keyed (not pasted). */
interface Typed {
  text: string;
  ms: number;
  enter: boolean;
  keyed: boolean;
}

/** Codes that are only ever printed as QR codes: reading one shows the scanner reads QR codes. */
const QR_ONLY = new Set(['TEST_CARD', 'STAFF_CARD', 'OLD_STAFF_CARD']);

/** "Test a scanner": scan into the box; it shows what the scanner typed and what that is, then notes the result. */
function TestScanner({ orgId, scanners, onTested }: { orgId: string; scanners: UsbScanner[]; onTested: () => void }) {
  const id = useId();
  const [value, setValue] = useState('');
  const [typed, setTyped] = useState<Typed | null>(null);
  const [picked, setWhich] = useState('');
  // The list may arrive after the first draw: until one is picked, the first.
  const which = scanners.some((s) => s.usbScannerId === picked) ? picked : (scanners[0]?.usbScannerId ?? '');
  const [saved, setSaved] = useState<string | null>(null);
  const started = useRef<number | null>(null);
  const act = useAction();
  const finish = (enter: boolean) => {
    const text = value.trim();
    if (!text) return;
    setTyped({ text, ms: started.current === null ? 0 : Math.round(performance.now() - started.current), enter, keyed: started.current !== null });
    started.current = null;
    setValue('');
    setSaved(null);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (started.current === null && e.key.length === 1) started.current = performance.now();
  };
  const note = async (result: TestResult) => {
    if (!which) return;
    if (await act.run(() => recordScannerTest(orgId, which, result), result)) {
      setSaved(dv.testSaved);
      onTested();
    }
  };
  const kind = typed ? scannedKind(typed.text) : 'EMPTY';
  const slow = typed ? typed.ms / Math.max(typed.text.length, 1) > SCANNER_MS_PER_CHAR : false;
  // A scanner types fast: text typed by hand or pasted proves nothing about the scanner.
  const byScanner = !!typed && typed.keyed && !slow;
  const readsQr = byScanner && QR_ONLY.has(kind);
  return (
    <section className="section" aria-labelledby="scanner-test">
      <h2 id="scanner-test">{dv.testScannerTitle}</h2>
      <Notice tone="warn">{dv.testScannerIntro}</Notice>
      <ol className="steps">
        <li>{dv.testStep1}</li>
        <li>{dv.testStep2}</li>
      </ol>
      <div className="scanner-test">
        <figure className="kiosk-test-card">
          <QrCode value={TEST_CARD} />
          <figcaption>{dv.testSample}</figcaption>
        </figure>
        <div>
          <div className="field">
            <label htmlFor={`${id}-box`}>{dv.testBox}</label>
            <input
              id={`${id}-box`}
              type="text"
              value={value}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setValue(e.target.value)}
              onKeyDown={onKeyDown}
              onBlur={() => finish(false)}
              aria-describedby={`${id}-hint`}
            />
            <p id={`${id}-hint`} className="hint">
              {dv.testBoxHint}
            </p>
          </div>
          <div role="status" aria-live="polite">
            {typed && (
              <>
                <p>
                  <strong>{dv.testRead(typed.text)}</strong> {dv.testKind[kind]}
                </p>
                {typed.enter ? <p className="muted small">{dv.testSpeed(typed.ms)}</p> : <Notice tone="warn">{dv.testNoEnter}</Notice>}
                {!typed.keyed ? <p className="small">{dv.testPasted}</p> : slow && <p className="small">{dv.testSlow}</p>}
                {readsQr ? <Notice tone="ok">{dv.testOk}</Notice> : byScanner && kind === 'LOOK_UP' && <Notice tone="warn">{dv.testNotProven}</Notice>}
              </>
            )}
          </div>
          {typed && (
            <button type="button" className="btn btn-text" onClick={() => setTyped(null)}>
              {dv.testClear}
            </button>
          )}
        </div>
      </div>
      {scanners.length > 0 && (
        <div className="toolbar">
          <SelectField
            label={dv.testWhich}
            name="usbScannerId"
            value={which}
            onChange={setWhich}
            options={scanners.map((s) => ({ value: s.usbScannerId, label: s.desk ? `${s.name} · ${s.desk}` : s.name }))}
          />
          <button type="button" className="btn btn-outlined" disabled={act.busy || !which} onClick={() => void note('READS_QR')}>
            {act.pending === 'READS_QR' ? t.saving : dv.testSaveQr}
          </button>
          <button type="button" className="btn btn-outlined" disabled={act.busy || !which} onClick={() => void note('BARCODES_ONLY')}>
            {act.pending === 'BARCODES_ONLY' ? t.saving : dv.testSaveBarcodes}
          </button>
          {saved && (
            <span className="small muted" role="status">
              {saved}
            </span>
          )}
        </div>
      )}
      <FormError error={act.error} />
    </section>
  );
}

type Opened = { kind: 'add' } | { kind: 'edit' | 'remove'; scanner: UsbScanner };

/** The USB scanners tab: the branch's list, and the test. */
export function UsbScanners({ orgId, branchId }: { orgId: string; branchId: string }) {
  const list = useAsync(() => listUsbScanners(orgId, branchId), [orgId, branchId]);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const done = (text: string) => {
    setNotice(text);
    list.reload();
  };
  return (
    <>
      <section className="section" aria-labelledby="usb-list">
        <div className="toolbar">
          <h2 id="usb-list">{dv.usbListTitle}</h2>
          <button type="button" className="btn btn-filled" onClick={() => setOpened({ kind: 'add' })}>
            {dv.addScanner}
          </button>
        </div>
        <p className="muted">{dv.usbIntro}</p>
        {notice && <Notice tone="ok">{notice}</Notice>}
        {list.loading ? (
          <SkeletonRows rows={3} />
        ) : list.error || !list.data ? (
          <ErrorState message={list.error ?? t.errorGeneric} onRetry={list.reload} />
        ) : !list.data.length ? (
          <EmptyState icon="scan" title={dv.usbNone} message={dv.usbNoneBody} />
        ) : (
          <TableWrap>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{dv.colScanner}</th>
                  <th scope="col">{dv.colConnection}</th>
                  <th scope="col">{dv.colDesk}</th>
                  <th scope="col">{dv.colAsset}</th>
                  <th scope="col">{dv.colTest}</th>
                  <th scope="col">
                    <span className="sr-only">{ct.actionsCol}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {list.data.map((s) => {
                  const test = testText(s);
                  return (
                    <tr key={s.usbScannerId}>
                      <td data-label={dv.colScanner}>
                        {s.name}
                        {s.model && <div className="muted small">{s.model}</div>}
                      </td>
                      <td data-label={dv.colConnection}>{dv.connections[s.connection]}</td>
                      <td data-label={dv.colDesk}>{s.desk}</td>
                      <td data-label={dv.colAsset}>{s.asset ? <Link to={paths.opsAsset(s.asset.assetId)}>{s.asset.tag}</Link> : dv.assetNone}</td>
                      <td data-label={dv.colTest}>
                        <Badge tone={test.tone}>{test.text}</Badge>
                        {s.lastTest && <div className="muted small">{dv.testedOn(s.lastTest.by.name, when(s.lastTest.at))}</div>}
                      </td>
                      <td className="cell-actions">
                        <MoreMenu
                          what={s.name}
                          actions={[
                            { key: 'edit', label: dv.edit, onSelect: () => setOpened({ kind: 'edit', scanner: s }) },
                            { key: 'remove', label: dv.removeScanner, danger: true, onSelect: () => setOpened({ kind: 'remove', scanner: s }) },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        )}
      </section>
      <TestScanner orgId={orgId} scanners={list.data ?? []} onTested={list.reload} />
      {(opened?.kind === 'add' || opened?.kind === 'edit') && (
        <ScannerDialog orgId={orgId} branchId={branchId} scanner={opened.kind === 'edit' ? opened.scanner : null} onClose={() => setOpened(null)} onSaved={() => done(dv.saved)} />
      )}
      {opened?.kind === 'remove' && (
        <ConfirmWithReason
          title={dv.removeTitle(opened.scanner.name)}
          body={dv.removeBody}
          confirmLabel={dv.removeAction}
          onClose={() => setOpened(null)}
          onConfirm={async (reason) => {
            await removeUsbScanner(orgId, opened.scanner.usbScannerId, reason);
            setOpened(null);
            done(dv.removed(opened.scanner.name));
          }}
        />
      )}
    </>
  );
}
