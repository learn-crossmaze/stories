// Who runs an owner script from their computer, for its audit entries (leftoverFiles.ts, moveStaffEmails.ts).

import { applicationDefault } from 'firebase-admin/app';

/** The Google account the credentials belong to, as Google tells it (null: it can't be found, or on the emulators). */
export async function googleAccount(): Promise<string | null> {
  if (process.env.FIRESTORE_EMULATOR_HOST) return null;
  try {
    const { access_token: token } = await applicationDefault().getAccessToken();
    // The token goes in the body, never in a web address (which ends up in logs).
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo', { method: 'POST', body: new URLSearchParams({ access_token: token }) });
    const info = (await res.json()) as { email?: unknown };
    return res.ok && typeof info.email === 'string' ? info.email : null;
  } catch {
    return null;
  }
}
