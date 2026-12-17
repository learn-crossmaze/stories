import type { Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import type { Functions } from 'firebase/functions';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Keep me signed in" with the real Firebase repository (auth/repository.ts), Firebase's own calls faked: a kept
// sign-in goes where getAuth() starts every tab (IndexedDB), so all tabs share it and a sign-out reaches them all.

const setPersistence = vi.fn(async () => undefined);
vi.mock('firebase/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/auth')>()),
  setPersistence,
}));

const { browserLocalPersistence, browserSessionPersistence, indexedDBLocalPersistence } = await import('firebase/auth');
const { firebaseAuthRepository } = await import('../auth/repository');

const auth = {} as Auth;
const repo = () => firebaseAuthRepository(auth, {} as Firestore, {} as Functions);

beforeEach(() => {
  setPersistence.mockClear();
  vi.stubGlobal('indexedDB', {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('keep me signed in', () => {
  it('keeps a sign-in in IndexedDB, as every tab starts on, and forgets one with the browser when not kept', async () => {
    await repo().keepSignedIn(true);
    expect(setPersistence).toHaveBeenLastCalledWith(auth, indexedDBLocalPersistence);
    await repo().keepSignedIn(false);
    expect(setPersistence).toHaveBeenLastCalledWith(auth, browserSessionPersistence);
    expect(setPersistence).toHaveBeenCalledTimes(2);
  });

  it('keeps it in localStorage in a browser without IndexedDB, where Firebase falls back to it too', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await repo().keepSignedIn(true);
    expect(setPersistence).toHaveBeenLastCalledWith(auth, browserLocalPersistence);
  });
});
