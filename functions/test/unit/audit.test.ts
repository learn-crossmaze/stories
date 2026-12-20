import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { AUDIT_DETAIL_NEEDS, auditDetails, auditNeed, auditNeedKey, UNLISTED } from '../../src/core/audit.js';
import { PERMISSIONS, SUPER_ADMIN_ONLY } from '../../src/generated/rbac.js';

// Who may read an audit entry's details (core/audit.ts): every action the code records in an organization's log is
// found in the source and must have its own line in the list, so a new action can't fall to the default unnoticed.
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));

/** The actions an expression can give, as written: `*` for a part filled in at run time. */
function actionsOf(e: ts.Expression, where: string): string[] {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return [e.text];
  if (ts.isParenthesizedExpression(e)) return actionsOf(e.expression, where);
  if (ts.isConditionalExpression(e)) return [...actionsOf(e.whenTrue, where), ...actionsOf(e.whenFalse, where)];
  if (ts.isTemplateExpression(e)) return [e.head.text + e.templateSpans.map((s) => `*${s.literal.text}`).join('')];
  throw new Error(`${where}: the audit action is not written out (a string, a template or a choice of strings)`);
}

interface Recorded {
  where: string;
  action: string;
  /** Written to the platform log (`orgId` null), which keeps its details on the line. */
  platform: boolean;
}

/** Every `recordAudit(tx, ctx, orgId, entry)` and `recordAuditNow(ctx, orgId, entry)` call in functions/src. */
function recorded(): Recorded[] {
  const out: Recorded[] = [];
  for (const file of files(SRC)) {
    if (file.endsWith(join('core', 'audit.ts'))) continue;
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && ['recordAudit', 'recordAuditNow'].includes(node.expression.text)) {
        const now = node.expression.text === 'recordAuditNow';
        const where = `${relative(SRC, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        const [org, entry] = now ? [node.arguments[1], node.arguments[2]] : [node.arguments[2], node.arguments[3]];
        if (!entry || !ts.isObjectLiteralExpression(entry)) throw new Error(`${where}: the audit entry is not written out as an object`);
        const prop = entry.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(source) === 'action');
        if (!prop) throw new Error(`${where}: the audit entry has no action`);
        const platform = org.kind === ts.SyntaxKind.NullKeyword;
        for (const action of actionsOf(prop.initializer, where)) out.push({ where, action, platform });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return out;
}

/**
 * The key that decides an action as written. A run-time part counts only after a key ending in "." that covers
 * everything before it (`deposit.*` is `deposit.`); a key that needs the run-time part to match does not.
 */
function keyFor(action: string): string | null {
  const star = action.indexOf('*');
  if (star < 0) return auditNeedKey(action);
  const key = auditNeedKey(action.slice(0, star));
  return key !== null && key.endsWith('.') ? key : null;
}

describe('who may read audit details', () => {
  const all = recorded();
  const inOrgs = all.filter((r) => !r.platform);

  it('finds the audit calls in the source', () => {
    expect(inOrgs.length).toBeGreaterThan(100);
    expect(inOrgs.map((r) => r.action)).toEqual(expect.arrayContaining(['salary.save', 'employee.setBank', 'member.update', 'deposit.*', 'employee.*']));
  });

  it('lists every action recorded in an organization’s log', () => {
    expect(inOrgs.filter((r) => keyFor(r.action) === null).map((r) => `${r.where} ${r.action}`)).toEqual([]);
  });

  it('uses every key it lists', () => {
    const used = new Set(inOrgs.map((r) => keyFor(r.action)));
    expect(Object.keys(AUDIT_DETAIL_NEEDS).filter((k) => !used.has(k))).toEqual([]);
  });

  it('names real permissions, never one only Super Admins hold', () => {
    for (const need of Object.values(AUDIT_DETAIL_NEEDS)) {
      if (need === null) continue;
      expect(PERMISSIONS).toHaveProperty([need]);
      expect(SUPER_ADMIN_ONLY).not.toContain(need);
    }
  });

  it('keeps pay, bank, private, staff, member and money details for those who may open them', () => {
    expect(auditNeed('salary.save')).toBe('salary.view');
    expect(auditNeed('payroll.inputs')).toBe('salary.view');
    for (const a of ['payroll.prepare', 'payroll.submit', 'payroll.approve', 'payroll.reject']) expect(auditNeed(a)).toBe('salary.view');
    expect(auditNeed('payroll.settings')).toBeNull();
    expect(auditNeed('payslip.open')).toBe('payslips.viewAll');
    expect(auditNeed('employee.setBank')).toBe('employees.bank');
    expect(auditNeed('employee.setPrivate')).toBe('employees.privateData');
    expect(auditNeed('employee.document.upload')).toBe('documents.verify');
    expect(auditNeed('employee.offer.release')).toBe('offers.release');
    expect(auditNeed('employee.update')).toBe('employees.view');
    expect(auditNeed('employee.resign')).toBe('employees.view');
    expect(auditNeed('staff.setRoles')).toBe('staff.view');
    expect(auditNeed('leave.apply')).toBe('attendance.view');
    expect(auditNeed('member.update')).toBe('members.view');
    expect(auditNeed('member.linkAccount')).toBe('members.view');
    expect(auditNeed('circulation.issue')).toBe('members.view');
    expect(auditNeed('subscription.create')).toBe('members.view');
    expect(auditNeed('payment.requestOnline')).toBe('payments.view');
    expect(auditNeed('payment.recordOffline')).toBe('payments.view');
    expect(auditNeed('payment.refund')).toBe('payments.view');
    expect(auditNeed('delivery.fee')).toBe('payments.view');
    expect(auditNeed('delivery.dispatch')).toBe('delivery.manage');
    expect(auditNeed('deposit.approve')).toBe('deposits.view');
    expect(auditNeed('transfer.create')).toBe('books.view');
    expect(auditNeed('branch.paymentGateway')).toBeNull();
    expect(auditNeed('roles.update')).toBeNull();
  });

  it('keeps the details of an action it doesn’t know for Super Admins', () => {
    expect(auditNeed('something.new')).toBe(UNLISTED);
    expect(SUPER_ADMIN_ONLY).toContain(UNLISTED);
    expect(PERMISSIONS[UNLISTED]).toEqual([]);
  });

  it('splits the details off only when there are any', () => {
    expect(auditDetails({ action: 'member.revealAadhaar', branchId: 'b1' })).toBeNull();
    expect(auditDetails({ action: 'member.revealAadhaar', branchId: 'b1', before: null, after: undefined })).toBeNull();
    expect(auditDetails({ action: 'salary.save', branchId: null, after: { monthlyGross: 30000 } })).toEqual({
      branchId: null,
      need: 'salary.view',
      before: null,
      after: { monthlyGross: 30000 },
    });
  });
});
