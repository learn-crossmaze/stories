// Quarterly TDS returns filed (docs/TDS.md §5): 24Q (salaries), 26Q (payments to residents), 27Q (to non-residents),
// one per quarter, filed by the CA. StoryMaze keeps when each was filed and its token number (the provisional receipt),
// for the whole organisation (one TAN). Filed again as a correction statement: the new day and token, with a reason;
// the earlier ones stay in its history.
import { FieldValue } from 'firebase-admin/firestore';
import { z } from 'zod';

import { recordAudit } from '../core/audit.js';
import { command } from '../core/callable.js';
import { errors } from '../core/errors.js';
import { ALL_BRANCHES } from '../core/rbac.js';
import { id } from '../core/schemas.js';
import { staffOf } from '../core/staff.js';
import { dateKeyIST } from '../core/time.js';
import { returnsCol } from './deductions.js';
import { FORMS, isFy, quarterBounds, type Quarter, TOKEN_RE } from './rules.js';

export interface TdsReturn {
  fy: string;
  quarter: Quarter;
  form: (typeof FORMS)[number];
  filedOn: string;
  token: string;
  by: { uid: string; name: string };
  history: { filedOn: string; token: string; by: { uid: string; name: string }; reason: string }[];
}

export const returnId = (fy: string, quarter: number, form: string) => `${fy}_Q${quarter}_${form}`;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date (YYYY-MM-DD)');

/** Records a quarter's return as filed (or filed again, with a reason): for all branches, by those who record TDS. */
export const record = command(
  'tds-recordReturn',
  z.strictObject({
    orgId: id,
    fy: z.string().refine(isFy, 'must be a financial year like 2026-27'),
    quarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    form: z.enum(FORMS),
    filedOn: day,
    token: z.string().trim().regex(TOKEN_RE, 'must be the 15-digit token number'),
    reason: z.string().trim().max(500).default(''),
  }),
  async ({ actor, input, requestId }, tx) => {
    await actor.require('tds.manage', input.orgId, ALL_BRANCHES, tx);
    const { to } = quarterBounds(input.fy, input.quarter);
    const today = dateKeyIST(new Date());
    if (today <= to || input.filedOn <= to) throw errors.conflict('QUARTER_NOT_OVER', undefined, 'filedOn');
    if (input.filedOn > today) throw errors.invalid('The day it was filed can’t be in the future.', 'filedOn');
    const ref = returnsCol(input.orgId).doc(returnId(input.fy, input.quarter, input.form));
    const snap = await tx.get(ref);
    const was = snap.exists ? (snap.data() as TdsReturn) : null;
    if (was && input.reason.length < 3) throw errors.invalid('Say why it was filed again (a correction statement, a wrong token).', 'reason');
    if (was && was.filedOn === input.filedOn && was.token === input.token) throw errors.conflict('ALREADY_DECIDED', 'This return is already recorded with this day and token.');
    const by = staffOf(actor);
    const history = was ? [...was.history, { filedOn: was.filedOn, token: was.token, by: was.by, reason: input.reason }].slice(-10) : [];
    const doc: TdsReturn = { fy: input.fy, quarter: input.quarter, form: input.form, filedOn: input.filedOn, token: input.token, by, history };
    tx.set(ref, { ...doc, updatedAt: FieldValue.serverTimestamp() });
    recordAudit(tx, { actorUid: actor.uid, actorEmail: actor.email, requestId }, input.orgId, {
      action: was ? 'tds.returnCorrect' : 'tds.returnFiled',
      entityType: 'tdsReturn',
      entityId: ref.id,
      reason: was ? input.reason : null,
      before: was ? { filedOn: was.filedOn, token: was.token } : undefined,
      after: { form: input.form, quarter: `${input.fy} Q${input.quarter}`, filedOn: input.filedOn, token: input.token },
    });
    return { returnId: ref.id };
  },
);
