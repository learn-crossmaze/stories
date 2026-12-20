import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command, query } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { GoogleMaps, MapsError, mapsSettingsOf, mapsSettingsRef } from '../core/maps.js';
import { inspectSecret, sealSecret } from '../core/secrets.js';

// Master control → Maps (docs/DELIVERY.md §8): the Google Maps key every organization's home delivery uses, set by a
// Super Admin. Maps is off until a key is saved and switched on here; each organization then switches on Delivery
// maps (core/modules.ts) at the branches that should use it. The key is sealed (core/secrets.ts) and never returned
// to a browser: the browser never calls Google itself, every search goes through the server (delivery/maps.ts).

/** What the page shows: on or off, and whether a key is saved (never the key). */
export const settings = query('platform-mapsSettings', z.strictObject({}), async ({ actor }) => {
  actor.requireSuperAdmin();
  const snap = await mapsSettingsRef().get();
  const key = inspectSecret(snap, 'apiKey');
  return {
    ...mapsSettingsOf(snap),
    hasApiKey: !!key.value,
    keyUnreadable: key.unopenable,
    updatedAt: snap.get('updatedAt')?.toDate().toISOString() ?? null,
  };
});

/**
 * Saves the key (write-only: left blank, the saved one is kept) and switches Maps on or off. Super Admins only;
 * recorded in the platform's audit log, without the key.
 */
export const saveSettings = command(
  'platform-saveMapsSettings',
  z.strictObject({
    enabled: z.boolean(),
    // A Google API key: letters, digits, - and _ (39 characters today; a little room for a change of format).
    apiKey: z
      .string()
      .trim()
      .max(100)
      .regex(/^[\w-]*$/, 'must be the API key from Google Cloud, letters and digits only')
      .default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    actor.requireSuperAdmin();
    const ref = mapsSettingsRef();
    const snap = await tx.get(ref);
    const saved = inspectSecret(snap, 'apiKey');
    const apiKey = input.apiKey || saved.value;
    if (input.enabled && !apiKey) {
      throw errors.invalid(`${saved.unopenable ? "The saved API key can't be read any more. " : ''}Paste the API key from Google Cloud before switching Maps on.`, 'apiKey');
    }
    const before = snap.exists ? mapsSettingsOf(snap) : null;
    tx.set(ref, {
      enabled: input.enabled,
      apiKey: apiKey ? sealSecret(apiKey, ref, 'apiKey') : null,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: actor.uid,
    });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, null, {
      action: 'maps.settings',
      entityType: 'platform',
      entityId: 'maps',
      before,
      after: { enabled: input.enabled, keyChanged: !!input.apiKey },
    });
    return { enabled: input.enabled, hasApiKey: !!apiKey };
  },
);

/**
 * Tries the saved key (switched on or not) by finding the place typed, so a Super Admin learns at once whether the
 * key works and which of Google's APIs still has to be enabled. It reaches Google, so who may try it is settled first.
 */
export const testMaps = query(
  'platform-testMaps',
  z.strictObject({ text: z.string().trim().min(3).max(200).default('MG Road, Bengaluru') }),
  async ({ actor, input }) => {
    actor.requireSuperAdmin();
    actor.assertDecided();
    const key = inspectSecret(await mapsSettingsRef().get(), 'apiKey').value;
    if (!key) throw errors.conflict('MAPS_OFF', 'Save the API key first.');
    const maps = new GoogleMaps(key);
    try {
      const found = await maps.geocode(input.text);
      return { found: !!found, formatted: found?.formatted ?? null };
    } catch (e) {
      if (e instanceof MapsError) throw errors.conflict('MAPS_ERROR', `Google Maps: ${e.message}`);
      throw e;
    }
  },
);
