import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

/** firebase-admin's name for the app made without one. */
const DEFAULT_APP = '[DEFAULT]';

// Only the default app counts. firebase-functions makes an app of its own, named, when it reads a Firestore trigger's
// event and finds no default one, which on a cold instance it does before this file is loaded (index.ts loads each
// function's code on first use): counting every app would skip this one, and getFirestore() below would then fail.
if (!getApps().some((app) => app.name === DEFAULT_APP)) initializeApp();

export const db = getFirestore();
export const auth = getAuth();

export { ENFORCE_APP_CHECK, REGION } from './options.js';
