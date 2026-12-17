#!/usr/bin/env node
// Gives the local emulators a sealing key (functions/src/core/secrets.ts) the first time, as `npm run emulators` starts.
// The functions emulator reads secrets from functions/.secret.local, which is git-ignored and never deployed
// (firebase.json ignores *.local). The key is random and stays on this computer; an existing one is left alone, so
// emulator data sealed with it stays readable. The seed script (functions/src/tools/seed.ts) reads the same file.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const file = new URL('../functions/.secret.local', import.meta.url);
const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
if (!/^STORIES_SEALING_KEY=/m.test(current)) {
  const gap = current && !current.endsWith('\n') ? '\n' : '';
  appendFileSync(file, `${gap}# Emulators only (tools/emulator-key.mjs): a random key for this computer. Never use it in production.\nSTORIES_SEALING_KEY=${randomBytes(32).toString('base64')}\n`);
  console.log('Created a local sealing key for the emulators in functions/.secret.local.');
}
