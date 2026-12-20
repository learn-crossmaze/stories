import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { ApiError, errorText } from '../data/api';
import type { FetchedFile } from '../data/files';
import { ft } from '../strings/files';
import { Dialog } from './Dialog';
import { setFileViewerHost, type ViewItem, type ViewRequest } from './fileView';
import { reportError } from './reportError';
import { ErrorState, Icon } from './ui';

// The console's own file viewer (as LITMUS's FileViewer.tsx): letters, offer previews, employee documents, payslips
// and CVs open here instead of a new browser tab each time. A picture is fitted to the window, with zoom and a quarter
// turn at a time; a PDF is shown by the browser's own PDF viewer in the page; any other file gets a Download button.
// Download and Open in new tab stay on every PDF and picture. Opened on a list, Previous and Next (or the arrow keys)
// step through it, each file fetched once it has been shown a moment (not every file passed over) and kept while the
// viewer is open.

/** How long the files stay in memory after the viewer closes: one opened in a new tab has loaded by then. */
export const FREE_AFTER_MS = 60_000;
/**
 * How long a file stepped to stays on screen before it is fetched. Holding an arrow key or clicking Next quickly
 * passes over files without fetching them: each fetch can be an opening on the server's record (a payslip drawn as a
 * PDF, an employee's ID document), and only the ones looked at should be.
 */
export const SETTLE_MS = 300;
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3] as const;

export type FileKind = 'image' | 'pdf' | 'other';

/**
 * What the viewer can show: a PDF, a picture the browser draws, or anything else (downloaded only). An SVG or an HTML
 * file is never drawn or opened in a tab: from a blob: address it would run as part of the console.
 */
export function kindOf(contentType: string, name: string): FileKind {
  const type = contentType.toLowerCase().split(';')[0]?.trim() ?? '';
  const untyped = !type || type === 'application/octet-stream';
  if (type === 'application/pdf' || (untyped && /\.pdf$/i.test(name))) return 'pdf';
  if (/^image\/(?:jpeg|png|webp|gif|bmp|avif)$/.test(type) || (untyped && /\.(?:jpe?g|png|webp|gif|bmp)$/i.test(name))) return 'image';
  return 'other';
}

/**
 * Draws the files opened with `showFiles` / `viewFiles` (fileView.ts) and `openFile` (data/files.ts). Mounted once by
 * the staff console's shell; another page (`resetKey`) closes the viewer.
 */
export function FileViewerHost({ resetKey }: { resetKey?: string }) {
  const [request, setRequest] = useState<(ViewRequest & { id: number }) | null>(null);
  const next = useRef(0);
  useEffect(() => {
    setFileViewerHost((r) => setRequest({ ...r, id: ++next.current }));
    return () => setFileViewerHost(null);
  }, []);
  const shownFor = useRef(resetKey);
  useEffect(() => {
    if (shownFor.current === resetKey) return;
    shownFor.current = resetKey;
    setRequest(null);
  }, [resetKey]);
  if (!request) return null;
  return <FileViewer key={request.id} items={request.items} start={request.index} onClose={() => setRequest(null)} />;
}

export function FileViewer({ items, start = 0, onClose }: { items: ViewItem[]; start?: number; onClose: () => void }) {
  const [index, setIndex] = useState(() => Math.min(Math.max(0, start), items.length - 1));
  const item = items[index] as ViewItem | undefined;
  // Each file once, however often this renders (development mounts everything twice): stepping back shows it again
  // from memory, not as another opening on the server's record.
  const openings = useRef(new Map<string, Promise<FetchedFile>>());
  const dropAll = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [shown, setShown] = useState<{ key: string; file?: FetchedFile; error?: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The file the viewer opened on, and one asked for again, are fetched at once; one stepped to waits SETTLE_MS.
  const stepped = useRef(false);
  const [zoom, setZoom] = useState(1);
  const [turn, setTurn] = useState(0);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    clearTimeout(dropAll.current);
    const held = openings.current;
    return () => {
      // Development unmounts and mounts again at once: that clears this before it runs.
      dropAll.current = setTimeout(() => {
        for (const opening of held.values())
          opening.then(
            (f) => URL.revokeObjectURL(f.url),
            () => undefined,
          );
        held.clear();
      }, FREE_AFTER_MS);
    };
  }, []);

  useEffect(() => {
    if (!item) return;
    let live = true;
    const show = () => {
      let opening = openings.current.get(item.key);
      if (!opening) {
        opening = item.load();
        opening.catch((e: unknown) => {
          if (!(e instanceof ApiError)) reportError(e, 'load', { file: item.name });
        });
        openings.current.set(item.key, opening);
      }
      const asked = opening;
      asked.then(
        (file) => {
          if (live) setShown({ key: item.key, file });
        },
        (e: unknown) => {
          // Forgotten, so that Try again asks again.
          if (openings.current.get(item.key) === asked) openings.current.delete(item.key);
          if (live) setShown({ key: item.key, error: errorText(e) });
        },
      );
    };
    // One already fetched shows at once; another stepped to is fetched only if it is still the one shown a moment later.
    const wait = stepped.current && !openings.current.has(item.key);
    const timer = wait ? setTimeout(show, SETTLE_MS) : undefined;
    if (!wait) show();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [item, attempt]);

  if (!item) return null;
  const file = shown?.key === item.key ? shown.file : undefined;
  const error = shown?.key === item.key ? shown.error : undefined;
  const name = item.name || file?.fileName || ft.kindOther;
  const kind = file ? kindOf(file.contentType, file.fileName) : null;
  const many = items.length > 1;

  const go = (step: number) => {
    stepped.current = true;
    setIndex((i) => (i + step + items.length) % items.length);
    setZoom(1);
    setTurn(0);
  };
  const zoomBy = (step: number) =>
    setZoom((z) => {
      const at = ZOOMS.findIndex((x) => x >= z);
      return ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (at < 0 ? 2 : at) + step))];
    });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (/^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
    // On a zoomed picture wider than the window, the arrow keys scroll it.
    const scrolls = !!stage.current?.contains(target) && stage.current.scrollWidth > stage.current.clientWidth;
    if (many && !scrolls && e.key === 'ArrowRight') go(1);
    else if (many && !scrolls && e.key === 'ArrowLeft') go(-1);
    else if (kind === 'image' && (e.key === '+' || e.key === '=')) zoomBy(1);
    else if (kind === 'image' && e.key === '-') zoomBy(-1);
    else return;
    e.preventDefault();
  };

  const subtitle = [many ? ft.position(index + 1, items.length) : '', kind ? (kind === 'pdf' ? ft.kindPdf : kind === 'image' ? ft.kindImage : ft.kindOther) : '', file ? ft.size(file.size) : '']
    .filter(Boolean)
    .join(' · ');

  return (
    <Dialog title={name} subtitle={subtitle || undefined} onClose={onClose} wide>
      <div className="file-viewer" onKeyDown={onKeyDown}>
        {many && (
          <p className="sr-only" aria-live="polite">
            {`${name}, ${ft.position(index + 1, items.length)}`}
          </p>
        )}
        <div className="fv-toolbar" role="toolbar" aria-label={ft.viewerToolbar}>
          {many && (
            <div className="fv-group">
              <button type="button" className="btn btn-outlined" onClick={() => go(-1)} aria-label={ft.previousFile}>
                <Icon name="chevronLeft" /> {ft.previous}
              </button>
              <button type="button" className="btn btn-outlined" onClick={() => go(1)} aria-label={ft.nextFile}>
                {ft.next} <Icon name="chevronRight" />
              </button>
            </div>
          )}
          {kind === 'image' && (
            <div className="fv-group">
              <button type="button" className="icon-button" aria-label={ft.zoomOut} title={ft.zoomOut} disabled={zoom <= ZOOMS[0]} onClick={() => zoomBy(-1)}>
                <Icon name="zoomOut" />
              </button>
              <button
                type="button"
                className="btn btn-text fv-zoom"
                title={ft.zoomFitHint}
                aria-label={zoom === 1 ? ft.zoomFitHint : `${ft.zoomFitHint} (${ft.zoomShown(Math.round(zoom * 100))})`}
                onClick={() => setZoom(1)}
              >
                {zoom === 1 ? ft.zoomFit : ft.zoomShown(Math.round(zoom * 100))}
              </button>
              <button type="button" className="icon-button" aria-label={ft.zoomIn} title={ft.zoomIn} disabled={zoom >= ZOOMS[ZOOMS.length - 1]} onClick={() => zoomBy(1)}>
                <Icon name="zoomIn" />
              </button>
              <button type="button" className="icon-button" aria-label={ft.rotate} title={ft.rotate} onClick={() => setTurn((x) => (x + 90) % 360)}>
                <Icon name="rotate" />
              </button>
            </div>
          )}
          {file && (
            <div className="fv-group fv-end">
              <a className="btn btn-outlined" href={file.url} download={file.fileName}>
                <Icon name="download" /> {ft.download}
              </a>
              {kind !== 'other' && (
                <a className="btn btn-outlined" href={file.url} target="_blank" rel="noopener noreferrer">
                  <Icon name="external" /> {ft.openTab}
                </a>
              )}
            </div>
          )}
        </div>
        <div
          ref={stage}
          className={`fv-stage${kind ? ` fv-stage-${kind}` : ''}`}
          role="region"
          aria-label={ft.stage(name)}
          aria-busy={(!file && !error) || undefined}
          // A picture can be zoomed past the window: the stage then scrolls with the keyboard too.
          tabIndex={kind === 'image' ? 0 : undefined}
        >
          {error ? (
            <ErrorState
              message={error}
              onRetry={() => {
                stepped.current = false;
                setShown(null);
                setAttempt((n) => n + 1);
              }}
            />
          ) : !file ? (
            <p className="fv-message muted" role="status">
              {ft.opening}
            </p>
          ) : kind === 'image' ? (
            <ImageView url={file.url} name={name} zoom={zoom} turn={turn} />
          ) : kind === 'pdf' ? (
            // No sandbox: the browser's PDF viewer does not load inside a sandboxed frame.
            <iframe src={file.url} title={ft.pdfFrame(name)} />
          ) : (
            <div className="fv-message">
              <p>{ft.noPreview}</p>
              <a className="btn btn-filled" href={file.url} download={file.fileName}>
                <Icon name="download" /> {ft.downloadNamed(file.fileName)}
              </a>
            </div>
          )}
        </div>
        {kind === 'pdf' && <p className="muted small">{ft.pdfHint}</p>}
        {many && <p className="muted small fv-keys">{ft.keysHint}</p>}
      </div>
    </Dialog>
  );
}

/** A picture fitted to the stage. `zoom` is times the fitted size; `turn` is degrees, a quarter turn at a time. */
function ImageView({ url, name, zoom, turn }: { url: string; name: string; zoom: number; turn: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const stage = box.current?.parentElement;
      // The stage less its padding (12px a side).
      if (stage) setRoom({ w: Math.max(0, stage.clientWidth - 24), h: Math.max(0, stage.clientHeight - 24) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  const quarter = turn % 180 !== 0;
  let size: { w: number; h: number; boxW: number; boxH: number } | null = null;
  if (natural && room && room.w > 0 && room.h > 0 && natural.w > 0 && natural.h > 0) {
    const [w, h] = quarter ? [natural.h, natural.w] : [natural.w, natural.h];
    // Never drawn larger than the picture itself at "Fit".
    const s = Math.min(room.w / w, room.h / h, 1) * zoom;
    size = { w: natural.w * s, h: natural.h * s, boxW: w * s, boxH: h * s };
  }
  return (
    <div ref={box} className="fv-image">
      <div className="fv-image-frame" style={size ? { width: size.boxW, height: size.boxH } : undefined}>
        <img
          src={url}
          alt={name}
          onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          style={
            size
              ? { position: 'absolute', left: '50%', top: '50%', width: size.w, height: size.h, maxWidth: 'none', maxHeight: 'none', transform: `translate(-50%, -50%) rotate(${turn}deg)` }
              : turn
                ? { transform: `rotate(${turn}deg)` }
                : undefined
          }
        />
      </div>
    </div>
  );
}
