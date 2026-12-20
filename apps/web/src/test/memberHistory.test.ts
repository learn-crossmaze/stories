import { describe as suite, expect, it } from 'vitest';

import { describe } from '../admin/members/MemberHistory';
import type { AuditEntry } from '../data/org';
import { lt } from '../strings/library';

const entry = (action: string): AuditEntry => ({
  id: 'x',
  actorUid: 'u',
  actorEmail: 'lib@stories.test',
  action,
  entityType: 'member',
  entityId: 'm',
  branchId: 'b',
  hasDetails: true,
  reason: null,
  at: new Date(),
});
const opened = (after: unknown) => ({ before: null, after });

suite('member audit trail wording', () => {
  it('describes circulation and payments in plain words once the details are open', () => {
    expect(describe(entry('circulation.issue'), opened({ copies: ['COPY-1'], titles: ['Treasure Island'] }))).toBe('Borrowed Treasure Island');
    expect(describe(entry('circulation.issue'), opened({ copies: ['COPY-1'] }))).toBe('Borrowed COPY-1');
    expect(describe(entry('circulation.return'), opened({ copies: ['COPY-1'], titles: ['Kidnapped'] }))).toBe('Returned Kidnapped');
    expect(describe(entry('payment.recordOffline'), opened({ amountMinor: 229900, method: 'OFFLINE_CASH', endAt: '2026-12-27T00:00:00.000Z' }))).toMatch(
      /^Paid ₹2,299 \(Cash\) · active until 27 Dec 2026$/,
    );
  });

  it('says what happened without the private part until the details are read (or for a reader who may not see them)', () => {
    expect(describe(entry('circulation.issue'))).toBe(lt.actIssuedPlain);
    expect(describe(entry('circulation.return'), null)).toBe(lt.actReturnedPlain);
    expect(describe(entry('circulation.exchange'))).toBe(lt.actExchangedPlain);
    expect(describe(entry('payment.recordOffline'))).toBe(lt.actPaidPlain);
    expect(describe(entry('payment.online'))).toBe(lt.actPaidPlain);
    expect(describe(entry('subscription.create'))).toBe(lt.actSubscribedPlain);
    expect(describe(entry('member.setStatus'))).toBe(lt.actStatusChanged);
    expect(describe(entry('payment.requestOnline'))).toBe(lt.actOnlineRequestedPlain);
    expect(describe(entry('payment.onlineUnapplied'))).toBe(lt.actOnlineUnappliedPlain);
    expect(describe(entry('deposit.propose'))).toBe(lt.actDepositProposedPlain);
    expect(describe(entry('member.register'))).toBe(lt.actRegistered);
  });

  it('falls back to the action name for anything new', () => {
    expect(describe(entry('member.somethingNew'))).toBe('Member somethingNew');
  });
});
