// Purchases & payments → Settings (docs/EXPENSES.md §4, §7): the company's bank accounts bills are paid from (each for
// every branch or some; the number sealed, its last 4 digits shown), and links to the order and bill settings kept in
// Master Control. Server: functions/src/expenses/accounts.ts.
import { useState } from 'react';
import { Link } from 'react-router';

import { type BankAccount, listBankAccounts, saveBankAccount, setBankAccountStatus } from '../../data/finance';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { EmptyState, ErrorState, Icon, makeStatusBadge, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { fi } from '../../strings/finance';
import { Dialog, DialogActions, Form, FormError, MultiPick, TextField, useAction, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const AccountBadge = makeStatusBadge<BankAccount['status']>({ ACTIVE: 'ok', CLOSED: 'muted' }, fi.accountStatus);
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCOUNT = /^\d{6,18}$/;

/** A new company bank account, or changes to one. The number is never shown: left empty, the one saved stays. */
function AccountDialog({ orgId, existing, onClose, onSaved }: { orgId: string; existing?: BankAccount; onClose: () => void; onSaved: (name: string) => void }) {
  const { branches } = useWorkspace();
  const [name, setName] = useState(existing?.name ?? '');
  const [bankName, setBankName] = useState(existing?.bankName ?? '');
  const [ifsc, setIfsc] = useState(existing?.ifsc ?? '');
  const [number, setNumber] = useState('');
  const [every, setEvery] = useState(!existing || existing.branchIds === null);
  const [some, setSome] = useState<string[]>(existing?.branchIds ?? []);
  const [touched, setTouched] = useState(false);
  const digits = number.replace(/\s/g, '');
  const problems = {
    name: name.trim().length >= 2 ? undefined : fi.accountNameError,
    bankName: bankName.trim().length >= 2 ? undefined : fi.bankNameError,
    ifsc: IFSC.test(ifsc.trim().toUpperCase()) ? undefined : fi.ifscError,
    number: (digits === '' && existing) || ACCOUNT.test(digits) ? undefined : fi.accountNumberError,
    branches: every || some.length ? undefined : fi.someBranchesError,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    await saveBankAccount(orgId, existing?.accountId ?? null, {
      name: name.trim(),
      bankName: bankName.trim(),
      ifsc: ifsc.trim().toUpperCase(),
      accountNumber: digits,
      branchIds: every ? null : some,
    });
    onSaved(name.trim());
    onClose();
  });
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  return (
    <Dialog title={existing ? fi.editAccount(existing.name) : fi.newAccount} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="name" label={fi.accountName} hint={fi.accountNameHint} value={name} onChange={setName} error={err('name')} />
        <TextField name="bankName" label={fi.bankName} value={bankName} onChange={setBankName} error={err('bankName')} />
        <TextField name="ifsc" label={fi.ifsc} value={ifsc} onChange={setIfsc} error={err('ifsc')} />
        <TextField
          name="accountNumber"
          label={fi.accountNumber}
          hint={existing ? fi.accountNumberKept(existing.last4) : fi.accountNumberHint}
          value={number}
          onChange={setNumber}
          error={err('number')}
          autoComplete="off"
        />
        <label className="check span-2">
          <input type="checkbox" checked={every} onChange={(e) => setEvery(e.target.checked)} /> {fi.everyBranch}
        </label>
        {!every && (
          <div className="span-2">
            <MultiPick name="branchIds" legend={fi.someBranches} options={branches.map((b) => ({ value: b.id, label: b.name }))} value={some} onChange={setSome} error={err('branches')} />
          </div>
        )}
        <div className="span-2">
          <FormError error={error} />
          <DialogActions busy={busy} submitLabel={fi.accountSave} onCancel={onClose} />
        </div>
      </Form>
    </Dialog>
  );
}

export function BankAccounts({ orgId }: { orgId: string }) {
  const { branches } = useWorkspace();
  const list = useAsync(() => listBankAccounts(orgId), [orgId]);
  const [editing, setEditing] = useState<BankAccount | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const status = useAction();
  const accounts = list.data?.accounts ?? [];
  const canEdit = !!list.data?.canEdit;
  const nameOf = (id: string) => branches.find((b) => b.id === id)?.name ?? id;
  return (
    <section className="section" aria-labelledby="bank-accounts">
      <div className="page-header-row">
        <h2 id="bank-accounts">{fi.accounts}</h2>
        {canEdit && (
          <button type="button" className="btn btn-filled" onClick={() => setEditing('new')}>
            <Icon name="plus" /> {fi.newAccount}
          </button>
        )}
      </div>
      <p className="muted small">{fi.accountsHint}</p>
      {notice && <Notice tone="ok">{notice}</Notice>}
      <FormError error={status.error} />
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !accounts.length ? (
        <EmptyState icon="wallet" title={fi.noAccounts} message={fi.noAccountsHint} />
      ) : (
        <TableWrap label={fi.accounts}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{fi.colAccount}</th>
                <th scope="col">{fi.bankName}</th>
                <th scope="col">{fi.colBranches}</th>
                <th scope="col">{fi.colStatus}</th>
                {canEdit && (
                  <th scope="col">
                    <span className="sr-only">{fi.colActions}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.accountId}>
                  <td>{fi.accountShown(a.name, a.last4)}</td>
                  <td>
                    {a.bankName}
                    <div className="small muted">{a.ifsc}</div>
                  </td>
                  <td>{a.branchIds === null ? fi.allBranches : a.branchIds.length <= 3 ? a.branchIds.map(nameOf).join(', ') : fi.branchCount(a.branchIds.length)}</td>
                  <td>
                    <AccountBadge status={a.status} />
                  </td>
                  {canEdit && (
                    <td className="row">
                      <button type="button" className="btn btn-text" onClick={() => setEditing(a)}>
                        {fi.edit}
                        <span className="sr-only"> {a.name}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-text"
                        disabled={status.busy}
                        onClick={() =>
                          status.run(async () => {
                            await setBankAccountStatus(orgId, a.accountId, a.status === 'ACTIVE' ? 'CLOSED' : 'ACTIVE');
                            list.reload();
                          })
                        }
                      >
                        {a.status === 'ACTIVE' ? fi.closeAccount : fi.openAccount}
                        <span className="sr-only"> {a.name}</span>
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {editing && (
        <AccountDialog
          orgId={orgId}
          existing={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setNotice(fi.accountSaved(name));
            list.reload();
          }}
        />
      )}
    </section>
  );
}

/** The bank accounts, and where the rest of the settings are (for those who keep the organisation's settings). */
export function SettingsTab({ orgId, keepsSettings }: { orgId: string; keepsSettings: boolean }) {
  return (
    <>
      <p className="muted">{fi.settingsIntro}</p>
      <BankAccounts orgId={orgId} />
      <section className="section" aria-labelledby="more-settings">
        <h2 id="more-settings">{fi.otherSettings}</h2>
        <p className="muted small">{fi.otherSettingsHint}</p>
        {keepsSettings ? (
          <ul className="plain-list">
            <li>
              <Link to={paths.adminSettingsPurchasing}>{fi.orderSettings}</Link>
            </li>
            <li>
              <Link to={paths.adminSettingsExpenses}>{fi.billSettings}</Link>
            </li>
          </ul>
        ) : (
          <p className="muted small">{fi.noSettings}</p>
        )}
      </section>
    </>
  );
}

/** Master Control → Company bank accounts (D95): the same list, for those who keep the organisation's settings. */
export function BankAccountsSettingsPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{fi.accounts}</PageTitle>
      </header>
      <BankAccounts orgId={org.id} />
    </>
  );
}
