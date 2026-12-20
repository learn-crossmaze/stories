import { useEffect, useId, useRef, useState } from 'react';

import { Icon } from '../../shared/ui';
import { type ExportFormat, saveSheet, type Sheet } from '../../shared/xlsx';
import { ft } from '../../strings/files';
import { useAction } from './Dialog';

/** A list ready to save: the file's name without its extension, the sheet (heading row first), and whether rows were left out. */
export interface ExportData {
  baseName: string;
  sheet: Sheet;
  /** More rows matched than were read (the export's cap): the person is told to narrow the filters. */
  capped?: boolean;
  /** The rows the file is about, when not every row after the heading is one (a salary register's total row). */
  count?: number;
}

/**
 * "Export": saves what a list shows, with its filters, as an Excel or a CSV file. `build` reads the rows when a format
 * is chosen (every page of a paged list, up to a cap), so the file is as the list is now. Shown only where the page
 * already shows the rows, so only to people who can see them. A disclosure menu (as the account menu): Escape and a
 * click outside close it, and what was saved, or why not, is said beside the button.
 */
export function ExportMenu({ what, build }: { what: string; build: () => Promise<ExportData> | ExportData }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('.export-menu button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    const onClick = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const save = (format: ExportFormat) => {
    setOpen(false);
    setNote(null);
    setError(null);
    button.current?.focus();
    void run(async () => {
      const data = await build();
      const count = data.count ?? Math.max(0, data.sheet.rows.length - 1);
      if (!count) return setNote(ft.exportNothing);
      const file = saveSheet(format, data.baseName, data.sheet);
      setNote(data.capped ? ft.exportCapped(count, file) : ft.exportDone(count, file));
    });
  };

  return (
    <div className="export" ref={box}>
      <button
        ref={button}
        type="button"
        className="btn btn-outlined"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={ft.exportMenu(what)}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="sheet" /> {busy ? ft.exporting : ft.export}
      </button>
      <div className="export-menu" id={menuId} hidden={!open}>
        <button type="button" onClick={() => save('xlsx')}>
          <Icon name="sheet" /> {ft.exportExcel}
        </button>
        <button type="button" onClick={() => save('csv')}>
          <Icon name="download" /> {ft.exportCsv}
        </button>
      </div>
      <p className={error ? 'export-note form-error' : 'export-note'} role={error ? 'alert' : 'status'}>
        {error ?? note}
      </p>
    </div>
  );
}
