import type { FirebaseApp } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import type { Functions } from 'firebase/functions';

// Set once at startup (main.tsx); feature code reads Firebase through here so
// tests can render screens without initializing Firebase.
// `app` reaches the services loaded only where a page needs them (Cloud Storage for album photos, shared/PrivateImage.tsx).
let current: { db: Firestore; fns: Functions; app?: FirebaseApp } | null = null;

export function setServices(s: { db: Firestore; fns: Functions; app?: FirebaseApp }) {
  current = s;
}

export function services() {
  if (!current) throw new Error('Firebase services are not initialized');
  return current;
}
