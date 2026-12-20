// Every browser flow of `npm run e2e`, by area (tools/browser/e2e.mjs runs them in this order, each on its own).
import { flows as counter } from './counter.mjs';
import { flows as member } from './member.mjs';
import { flows as people } from './people.mjs';

export const FLOWS = [...counter, ...people, ...member];
