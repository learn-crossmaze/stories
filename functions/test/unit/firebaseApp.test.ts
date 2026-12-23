import { deleteApp, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { describe, expect, it, vi } from 'vitest';

// The deployed functions load their code on first use (functions/src/index.ts). A Firestore trigger's event is read by
// firebase-functions before that, and when there is no default app it makes one of its own under this name.
const FUNCTIONS_SDK_APP = '__FIREBASE_FUNCTIONS_SDK__';

describe('core/firebase.ts', () => {
  it('makes the default app when firebase-functions has made its own first, as on a cold trigger', async () => {
    // test/setup.ts has loaded the core already: start again as a cold instance does.
    await Promise.all(getApps().map((app) => deleteApp(app)));
    initializeApp({ projectId: 'demo-storymaze' }, FUNCTIONS_SDK_APP);
    vi.resetModules();

    const { db } = await import('../../src/core/firebase.js');

    expect(db).toBeDefined();
    expect(getApp().name).toBe('[DEFAULT]');
    expect(
      getApps()
        .map((app) => app.name)
        .sort(),
    ).toEqual(['[DEFAULT]', FUNCTIONS_SDK_APP]);
  });
});
