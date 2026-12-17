import type { FetchedFile } from '../data/files';

// Files shown in the console's own viewer (FileViewer.tsx draws it) instead of a new browser tab each time, as
// LITMUS's fileView.ts. Kept apart from the viewer so that data code (data/files.ts openFile) can open it without
// importing React components. <FileViewerHost /> is mounted once by the staff console's shell; without it (a page
// drawn on its own, as in some tests) a file opens in a new tab as before.

export interface ViewItem {
  /** Tells the files apart: one already fetched is shown again from memory, not asked for again. */
  key: string;
  /** What the viewer calls it ("Payslip, March 2026"); the server's file name is the one it is saved under. */
  name: string;
  /**
   * Fetches the file. Called once per file the viewer shows (each call can be an opening on the server's record),
   * and only when it is shown: stepping through a list fetches as it goes, skipping files passed over quickly. The
   * viewer frees the address when done.
   */
  load: () => Promise<FetchedFile>;
}

export interface ViewRequest {
  items: ViewItem[];
  /** The one shown first. */
  index: number;
}

type Host = (request: ViewRequest) => void;
let host: Host | null = null;

/** The mounted FileViewerHost registers here (null when it goes). */
export function setFileViewerHost(next: Host | null): void {
  host = next;
}

/** Whether a viewer is mounted to show files in. */
export const fileViewerMounted = () => host !== null;

/** Opens the viewer on these files; false when no viewer is mounted (or there is nothing to show). */
export function showFiles(request: ViewRequest): boolean {
  if (!host || !request.items.length) return false;
  host({ items: request.items, index: Math.min(Math.max(0, Math.trunc(request.index) || 0), request.items.length - 1) });
  return true;
}

/**
 * Opens a file in a new browser tab: the tab first, so the browser takes it as the answer to the click, then the
 * file once it arrives. A failure closes the tab again and is thrown to the caller.
 */
export async function openInTab(load: () => Promise<FetchedFile>): Promise<void> {
  const tab = window.open('', '_blank');
  try {
    const { url } = await load();
    if (tab) tab.location.href = url;
    else window.location.assign(url);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/**
 * Shows files from a list (an employee's documents, a run's payslips) in the viewer, starting at `index`, with
 * Previous and Next. With no viewer mounted, the chosen one opens in a new tab.
 */
export async function viewFiles(items: ViewItem[], index = 0): Promise<void> {
  if (showFiles({ items, index })) return;
  const item = items[index];
  if (item) await openInTab(item.load);
}
