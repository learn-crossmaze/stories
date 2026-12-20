import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../data/api';
import type { FetchedFile } from '../data/files';
import type { ViewItem } from '../shared/fileView';
import { setErrorSink } from '../shared/reportError';
import { t } from '../strings';
import { ft } from '../strings/files';

// The console's own file viewer (shared/FileViewer.tsx): pictures with zoom and turn, PDFs in the browser's own viewer,
// Download and Open in new tab, Previous and Next through a list, each file fetched once and freed after closing; and
// how files reach it (openFile, viewFiles), or a new tab where no viewer is mounted.
type Sent = { action: string } & Record<string, unknown>;
const world = vi.hoisted(() => ({ calls: [] as unknown[], respond: (() => ({})) as (data: never) => unknown }));
const calls = world.calls as Sent[];
vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    world.calls.push(data);
    const answer = world.respond(data as never);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));

const { FileViewer, FileViewerHost, FREE_AFTER_MS, kindOf, SETTLE_MS } = await import('../shared/FileViewer');
const { fileViewerMounted, showFiles, viewFiles } = await import('../shared/fileView');
const { openFile } = await import('../data/files');
const { resetBackendState } = await import('../data/api');

const fetched = (fileName: string, contentType: string, url: string, size = 2048): FetchedFile => ({ url, contentType, fileName, size });
let loads: Record<string, number> = {};
const item = (key: string, name: string, file: () => FetchedFile | Promise<FetchedFile>): ViewItem => ({
  key,
  name,
  load: async () => {
    loads[key] = (loads[key] ?? 0) + 1;
    return file();
  },
});
const three = () => [
  item('a', 'Payslip · Asha Rao', () => fetched('payslip-a.pdf', 'application/pdf', 'blob:test/a')),
  item('b', 'Aadhaar · Asha Rao', () => fetched('aadhaar.jpg', 'image/jpeg', 'blob:test/b', 300_000)),
  item('c', 'CV · Ravi Kumar', () => fetched('ravi.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'blob:test/c')),
];

let revoked: string[] = [];
let restoreSink: ReturnType<typeof setErrorSink>;
beforeEach(() => {
  loads = {};
  revoked = [];
  calls.length = 0;
  world.respond = () => ({});
  resetBackendState();
  let n = 0;
  URL.createObjectURL = () => `blob:made/${++n}`;
  URL.revokeObjectURL = (url: string) => void revoked.push(url);
  restoreSink = setErrorSink(() => undefined);
});
afterEach(() => {
  setErrorSink(restoreSink);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('what the viewer can show', () => {
  it('draws PDFs and pictures, and never an SVG or a web page (from a blob: address they would run as the console)', () => {
    expect(kindOf('application/pdf', 'x')).toBe('pdf');
    expect(kindOf('application/octet-stream', 'Offer.PDF')).toBe('pdf');
    expect(kindOf('image/jpeg', 'x')).toBe('image');
    expect(kindOf('image/png; charset=binary', 'x')).toBe('image');
    expect(kindOf('', 'scan.jpeg')).toBe('image');
    expect(kindOf('image/svg+xml', 'logo.svg')).toBe('other');
    expect(kindOf('text/html', 'page.pdf')).toBe('other');
    expect(kindOf('application/msword', 'cv.doc')).toBe('other');
  });
});

describe('the file viewer', () => {
  it('steps through a list with Previous, Next and the arrow keys, fetching each file once, as it is shown', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<FileViewer items={three()} start={0} onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: 'Payslip · Asha Rao' });
    expect(within(dialog).getByRole('status')).toHaveTextContent(ft.opening);

    // A PDF: the browser's own viewer in the page, with Download and Open in new tab on the file in memory.
    expect(await within(dialog).findByTitle(ft.pdfFrame('Payslip · Asha Rao'))).toHaveAttribute('src', 'blob:test/a');
    expect(within(dialog).getByText(`${ft.position(1, 3)} · ${ft.kindPdf} · ${ft.size(2048)}`)).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: ft.download })).toHaveAttribute('download', 'payslip-a.pdf');
    expect(within(dialog).getByRole('link', { name: ft.download })).toHaveAttribute('href', 'blob:test/a');
    const tab = within(dialog).getByRole('link', { name: ft.openTab });
    expect(tab).toHaveAttribute('target', '_blank');
    expect(tab).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(dialog).queryByRole('button', { name: ft.zoomIn })).not.toBeInTheDocument();
    expect(loads).toEqual({ a: 1 });

    // Next: a picture, fetched only now.
    await user.click(within(dialog).getByRole('button', { name: ft.nextFile }));
    expect(await screen.findByRole('img', { name: 'Aadhaar · Asha Rao' })).toHaveAttribute('src', 'blob:test/b');
    expect(screen.getByRole('dialog', { name: 'Aadhaar · Asha Rao' })).toBeInTheDocument();
    expect(screen.getByText(`${ft.position(2, 3)} · ${ft.kindImage} · ${ft.size(300_000)}`)).toBeInTheDocument();
    expect(loads).toEqual({ a: 1, b: 1 });

    // The arrow keys (focus is on Next): a Word file can't be shown, so it offers its download, and no new tab.
    fireEvent.keyDown(screen.getByRole('button', { name: ft.nextFile }), { key: 'ArrowRight' });
    expect(await screen.findByText(ft.noPreview)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: ft.downloadNamed('ravi.docx') })).toHaveAttribute('download', 'ravi.docx');
    expect(screen.queryByRole('link', { name: ft.openTab })).not.toBeInTheDocument();

    // Round again and back: nothing is fetched twice.
    fireEvent.keyDown(screen.getByRole('button', { name: ft.nextFile }), { key: 'ArrowRight' });
    expect(await screen.findByTitle(ft.pdfFrame('Payslip · Asha Rao'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: ft.previousFile }));
    await user.click(screen.getByRole('button', { name: ft.previousFile }));
    expect(await screen.findByRole('img', { name: 'Aadhaar · Asha Rao' })).toBeInTheDocument();
    expect(loads).toEqual({ a: 1, b: 1, c: 1 });

    await user.click(screen.getByRole('button', { name: t.closeDialog }));
    expect(onClose).toHaveBeenCalled();
  });

  it('fetches only the file stepped to, not every one passed over on the way (a held arrow key, quick clicks on Next)', async () => {
    const user = userEvent.setup();
    const five = [
      ...three(),
      item('d', 'Offer · Meera Iyer', () => fetched('offer-d.pdf', 'application/pdf', 'blob:test/d')),
      item('e', 'Payslip · Ravi Kumar', () => fetched('payslip-e.pdf', 'application/pdf', 'blob:test/e')),
    ];
    render(<FileViewer items={five} start={0} onClose={() => undefined} />);
    // The one it opened on, at once.
    expect(await screen.findByTitle(ft.pdfFrame('Payslip · Asha Rao'))).toBeInTheDocument();
    expect(loads).toEqual({ a: 1 });

    // A held key: the repeats step on before the files passed over are fetched.
    const next = screen.getByRole('button', { name: ft.nextFile });
    fireEvent.keyDown(next, { key: 'ArrowRight' });
    fireEvent.keyDown(next, { key: 'ArrowRight', repeat: true });
    fireEvent.keyDown(next, { key: 'ArrowRight', repeat: true });
    expect(screen.getByRole('dialog', { name: 'Offer · Meera Iyer' })).toBeInTheDocument();
    expect(await screen.findByTitle(ft.pdfFrame('Offer · Meera Iyer'))).toBeInTheDocument();
    expect(loads).toEqual({ a: 1, d: 1 });

    // Quick clicks: only where they stop. Back over one already fetched shows it at once, with no new fetch.
    await user.click(next);
    await user.click(next);
    expect(await screen.findByTitle(ft.pdfFrame('Payslip · Asha Rao'))).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, SETTLE_MS * 2));
    expect(loads).toEqual({ a: 1, d: 1 });
    await user.click(screen.getByRole('button', { name: ft.previousFile }));
    await user.click(screen.getByRole('button', { name: ft.previousFile }));
    expect(await screen.findByTitle(ft.pdfFrame('Offer · Meera Iyer'))).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, SETTLE_MS * 2));
    expect(loads).toEqual({ a: 1, d: 1 });
  });

  it('zooms and turns a picture, with the buttons and the + and − keys', async () => {
    const user = userEvent.setup();
    render(<FileViewer items={[item('b', 'Aadhaar · Asha Rao', () => fetched('aadhaar.jpg', 'image/jpeg', 'blob:test/b'))]} onClose={() => undefined} />);
    const picture = await screen.findByRole('img', { name: 'Aadhaar · Asha Rao' });
    // One file: no Previous or Next.
    expect(screen.queryByRole('button', { name: ft.nextFile })).not.toBeInTheDocument();
    const fit = screen.getByRole('button', { name: ft.zoomFitHint });
    expect(fit).toHaveTextContent(ft.zoomFit);
    await user.click(screen.getByRole('button', { name: ft.zoomIn }));
    await user.click(screen.getByRole('button', { name: ft.zoomIn }));
    expect(fit).toHaveTextContent(ft.zoomShown(150));
    fireEvent.keyDown(fit, { key: '-' });
    expect(fit).toHaveTextContent(ft.zoomShown(125));
    await user.click(fit);
    expect(fit).toHaveTextContent(ft.zoomFit);
    for (let i = 0; i < 3; i++) await user.click(screen.getByRole('button', { name: ft.zoomOut }));
    expect(fit).toHaveTextContent(ft.zoomShown(50));
    expect(screen.getByRole('button', { name: ft.zoomOut })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: ft.rotate }));
    expect(picture.style.transform).toContain('rotate(90deg)');
    // A picture can be zoomed past the window, so its stage takes keyboard focus (to scroll it).
    expect(screen.getByRole('region', { name: ft.stage('Aadhaar · Asha Rao') })).toHaveAttribute('tabindex', '0');
  });

  it('says why a file could not be opened, and Try again asks again', async () => {
    const user = userEvent.setup();
    let refuse = true;
    render(
      <FileViewer
        items={[
          item('a', 'Offer letter', () => {
            if (refuse) throw new ApiError('You do not have access to this file.', 'FORBIDDEN');
            return fetched('offer.pdf', 'application/pdf', 'blob:test/a');
          }),
        ]}
        onClose={() => undefined}
      />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have access to this file.');
    expect(screen.queryByRole('link', { name: ft.download })).not.toBeInTheDocument();
    refuse = false;
    await user.click(screen.getByRole('button', { name: t.retry }));
    expect(await screen.findByTitle(ft.pdfFrame('Offer letter'))).toBeInTheDocument();
    expect(loads).toEqual({ a: 2 });
  });

  it('frees the files a minute after closing, so one opened in a new tab has loaded by then', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<FileViewer items={three()} start={1} onClose={() => undefined} />);
    await screen.findByRole('img', { name: 'Aadhaar · Asha Rao' });
    await user.click(screen.getByRole('button', { name: ft.nextFile }));
    await screen.findByText(ft.noPreview);
    vi.useFakeTimers();
    unmount();
    await vi.advanceTimersByTimeAsync(FREE_AFTER_MS - 1000);
    expect(revoked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(revoked.sort()).toEqual(['blob:test/b', 'blob:test/c']);
  });
});

describe('opening files', () => {
  const pdf = { fileName: 'offer-ravi.pdf', contentType: 'application/pdf', content: btoa('%PDF-1.4') };

  it('openFile reads the file first, then shows it in the mounted viewer; another page closes it', async () => {
    world.respond = (d: Sent) => (d.action === 'offers-preview' ? pdf : {});
    const { rerender } = render(<FileViewerHost resetKey="/people/offers" />);
    expect(fileViewerMounted()).toBe(true);
    await act(() => openFile('offers-preview', { name: 'Ravi' }));
    expect(calls).toEqual([expect.objectContaining({ action: 'offers-preview', name: 'Ravi' })]);
    const dialog = await screen.findByRole('dialog', { name: 'offer-ravi.pdf' });
    expect(await within(dialog).findByTitle(ft.pdfFrame('offer-ravi.pdf'))).toHaveAttribute('src', 'blob:made/1');
    // Shown from memory: the server was asked once.
    expect(calls).toHaveLength(1);
    rerender(<FileViewerHost resetKey="/people" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('openFile throws a refusal to the caller (a preview with something missing) and opens nothing', async () => {
    world.respond = () => new FirebaseError('functions/invalid-argument', 'Enter the salary.');
    render(<FileViewerHost />);
    await expect(openFile('offers-preview', {})).rejects.toThrow('Enter the salary.');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('without a viewer, a file opens in a new tab as before (the tab first, so the browser allows it)', async () => {
    world.respond = () => pdf;
    expect(fileViewerMounted()).toBe(false);
    expect(showFiles({ items: three(), index: 0 })).toBe(false);
    const tab = { location: { href: '' }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    await openFile('letters-preview', {});
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.location.href).toBe('blob:made/1');

    // A list without a viewer: the chosen file in a new tab.
    await viewFiles(three(), 1);
    expect(tab.location.href).toBe('blob:test/b');
    expect(loads).toEqual({ b: 1 });

    // A failure closes the tab again.
    await expect(viewFiles([item('x', 'X', () => Promise.reject(new ApiError('Gone.', 'NOT_FOUND')))])).rejects.toThrow('Gone.');
    expect(tab.close).toHaveBeenCalled();
  });

  it('viewFiles opens the mounted viewer where it was asked, without fetching anything else', async () => {
    render(<FileViewerHost />);
    await act(() => viewFiles(three(), 2));
    expect(await screen.findByRole('dialog', { name: 'CV · Ravi Kumar' })).toBeInTheDocument();
    await waitFor(() => expect(loads).toEqual({ c: 1 }));
  });
});
