// Files the server sends as base64 (letters, documents, payslips).
import { fileViewerMounted, openInTab, showFiles } from '../shared/fileView';
import { call } from './api';

interface FileResponse {
  fileName: string;
  contentType: string;
  content: string;
}

export interface FetchedFile {
  /** A blob: address for the file. The caller revokes it (URL.revokeObjectURL) when done with it. */
  url: string;
  contentType: string;
  fileName: string;
  /** In bytes. */
  size: number;
}

/** A file sent as base64, held in memory with an address the page can show or save it from. */
export function fileFromBase64(content: string, contentType: string, fileName: string): FetchedFile {
  const blob = new Blob([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], { type: contentType });
  return { url: URL.createObjectURL(blob), contentType, fileName, size: blob.size };
}

/** Fetches a file from an action, to show inside the page. One call is one opening on the server's record. */
export async function fetchFile(action: string, data: Record<string, unknown>): Promise<FetchedFile> {
  const res = await call<FileResponse>(action, data);
  return fileFromBase64(res.content, res.contentType, res.fileName);
}

/**
 * Fetches a file from an action and shows it in the console's file viewer (shared/FileViewer.tsx), or in a new tab
 * where there is none. The file is read before the viewer opens, so a refusal (a preview with something missing,
 * say) is thrown to the caller, as before.
 */
export async function openFile(action: string, data: Record<string, unknown>) {
  if (!fileViewerMounted()) return openInTab(() => fetchFile(action, data));
  const file = await fetchFile(action, data);
  const shown = showFiles({ items: [{ key: `${action}:${file.url}`, name: file.fileName, load: () => Promise.resolve(file) }], index: 0 });
  // The console was left while the file was on its way: nothing shows it.
  if (!shown) URL.revokeObjectURL(file.url);
}

/** Saves a file held in memory under its name (the browser's download). */
export function saveFile(file: Pick<FetchedFile, 'url' | 'fileName'>) {
  const a = document.createElement('a');
  a.href = file.url;
  a.download = file.fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Fetches a file from an action and saves it under the name the server gives it. */
export async function downloadFile(action: string, data: Record<string, unknown>) {
  const file = await fetchFile(action, data);
  saveFile(file);
  setTimeout(() => URL.revokeObjectURL(file.url), 60_000);
}

/** A file's contents as base64 (for uploads). */
export function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
