// Cloud Storage from the browser, loaded the first time a page needs it (the rest of the app never does): album
// photos read with a pass (shared/PrivateImage.tsx, D77) and the print & brand kit's files, uploaded straight to an
// upload slot the server opened and read with a pass (data/printkit.ts, D160). The Storage rules decide each time.
import { env } from '../config/env';
import { services } from './services';

type StorageModule = typeof import('firebase/storage');

let loaded: Promise<{ mod: StorageModule; s: ReturnType<StorageModule['getStorage']> }> | null = null;

/** The Storage SDK and this app's bucket, connected to the emulator in development. */
export function storageApi() {
  loaded ??= import('firebase/storage').then((mod) => {
    const app = services().app;
    if (!app) throw new Error('Firebase is not set up');
    const s = mod.getStorage(app);
    if (env.useEmulators) mod.connectStorageEmulator(s, env.emulatorHost, env.emulatorPorts.storage);
    return { mod, s };
  });
  return loaded;
}

/** A stored file the Storage rules let this person read, as a blob. */
export async function loadBlob(path: string): Promise<Blob> {
  const { mod, s } = await storageApi();
  return mod.getBlob(mod.ref(s, path));
}

/**
 * Uploads a file to a path, resumable (a large file survives a short drop in the connection), as the type given (the
 * Storage rules compare it with what the server expects). `onProgress` gets the share sent, 0 to 1.
 */
export async function uploadResumable(path: string, file: Blob, contentType: string, onProgress?: (share: number) => void): Promise<void> {
  const { mod, s } = await storageApi();
  const task = mod.uploadBytesResumable(mod.ref(s, path), file, { contentType });
  await new Promise<void>((resolve, reject) => {
    task.on(
      'state_changed',
      (snap) => onProgress?.(snap.totalBytes ? snap.bytesTransferred / snap.totalBytes : 0),
      reject,
      () => resolve(),
    );
  });
}
