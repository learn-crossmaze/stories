import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import { MultiPick } from '../admin/components/Dialog';
import { ApiError, type FieldIssue, toApiError } from '../data/api';
import { REASONS } from '../generated/errors';
import { FormError, useSubmit } from '../shared/Dialog';
import { SelectField, TextField } from '../shared/fields';
import { Form, FormFields, IssueAt, issuesOf } from '../shared/formIssues';
import { t } from '../strings';

// The server's problems with a form, each at its field: what INVALID_INPUT carries, how a form shows it, and how the
// form's message says what no field shows.
const refused = (issues: unknown, message = 'Please correct 2 fields.') =>
  Object.assign(new FirebaseError('functions/invalid-argument', `${message} [400]`), { details: { reason: 'INVALID_INPUT', issues } });
/** What a command fails with (data/api.ts turns the SDK's error into an ApiError). */
const refusal = (issues: unknown) => Promise.reject(toApiError(refused(issues)));
const conflict = () => Promise.reject(toApiError(Object.assign(new FirebaseError('functions/failed-precondition', 'That code is taken.'), { details: { reason: 'BRANCH_CODE_TAKEN' } })));

const issue = (path: string, label: string, message: string): FieldIssue => ({ path, label, message });

beforeEach(() => cleanup());

describe('what the app makes of a refusal', () => {
  it('keeps the reason and every field problem the server sends', () => {
    const e = toApiError(refused([issue('fullName', 'Name', 'Enter at least 2 characters.'), issue('phone', 'Mobile number', 'Enter a valid mobile number.')]));
    expect(e).toBeInstanceOf(ApiError);
    expect(e.reason).toBe('INVALID_INPUT');
    expect(e.message).toBe('Please correct 2 fields.');
    expect(e.issues).toEqual([issue('fullName', 'Name', 'Enter at least 2 characters.'), issue('phone', 'Mobile number', 'Enter a valid mobile number.')]);
    expect(issuesOf(e)).toBe(e.issues);
  });

  it('keeps only problems shaped as the server sends them, and none for other failures', () => {
    const e = toApiError(refused([issue('name', 'Name', 'Required.'), { path: 3, message: 'x' }, null, 'text', { path: 'code', message: 'Already taken.' }]));
    expect(e.issues).toEqual([issue('name', 'Name', 'Required.'), issue('code', '', 'Already taken.')]);
    const taken = toApiError(Object.assign(new FirebaseError('functions/failed-precondition', 'That code is taken.'), { details: { reason: 'BRANCH_CODE_TAKEN' } }));
    expect(taken.reason).toBe('BRANCH_CODE_TAKEN');
    expect(issuesOf(taken)).toEqual([]);
    expect(issuesOf(new Error('boom'))).toEqual([]);
  });

  it('falls back on the kind of failure for a reason this app does not know yet', () => {
    const e = toApiError(Object.assign(new FirebaseError('functions/failed-precondition', 'Something new.'), { details: { reason: 'ADDED_LATER' } }));
    expect(e.reason).toBe('UNKNOWN');
    expect(e.message).toBe('Something new.');
    expect(toApiError(new FirebaseError('functions/permission-denied', 'No.')).reason).toBe('FORBIDDEN');
  });

  it('knows every reason the server may send (the copy generated from functions/src/core/errors.ts)', () => {
    expect(REASONS.INVALID_INPUT.kind).toBe('invalid-argument');
    expect(Object.keys(REASONS).length).toBeGreaterThan(50);
    for (const [reason, { message }] of Object.entries(REASONS)) expect(message, reason).toMatch(/^[A-Z].*[.?!]$/);
  });
});

/** A small form as the console's dialogs build it: its own checks first, then the server's answer. */
function Person({ answer }: { answer: () => Promise<void> }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [kind, setKind] = useState('A');
  const [tags, setTags] = useState<string[]>([]);
  const { error, issues, submit } = useSubmit(answer);
  return (
    <Form onSubmit={submit} issues={issues}>
      <TextField name="fullName" label="Full name" value={name} onChange={setName} />
      <TextField name="address.postalCode" label="PIN code" value={phone} onChange={setPhone} hint="Six digits." />
      <SelectField
        name="kind"
        label="Kind"
        value={kind}
        onChange={setKind}
        options={[
          { value: 'A', label: 'A' },
          { value: 'B', label: 'B' },
        ]}
      />
      <MultiPick legend="Tags" name="tags" options={[{ value: 'x', label: 'Ex' }]} value={tags} onChange={setTags} />
      <IssueAt name="guardianMemberId" />
      <FormError error={error} />
      <button type="submit">Save</button>
    </Form>
  );
}

describe('a form showing the server’s problems', () => {
  it('shows each problem at its field, marks it, and takes the person to the first one', async () => {
    const user = userEvent.setup();
    render(
      <Person
        answer={() =>
          refusal([
            issue('fullName', 'Name', 'Enter at least 2 characters.'),
            issue('address.postalCode', 'PIN code', 'Enter a valid PIN code.'),
            issue('kind', 'Kind', 'Choose one of the options.'),
            issue('tags', 'Tags', 'Choose at least 1.'),
            issue('guardianMemberId', 'Guardian', 'Choose the guardian.'),
          ])
        }
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const name = await screen.findByLabelText('Full name');
    await waitFor(() => expect(name.getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByText('Enter at least 2 characters.').id).toBeTruthy();
    expect(name.getAttribute('aria-describedby')).toBe(screen.getByText('Enter at least 2 characters.').id);
    const pin = screen.getByLabelText('PIN code');
    expect(pin.getAttribute('aria-invalid')).toBe('true');
    expect(pin.getAttribute('aria-describedby')?.split(' ')).toHaveLength(2);
    expect(screen.getByText('Enter a valid PIN code.')).toBeTruthy();
    expect(screen.getByLabelText('Kind').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Choose at least 1.')).toBeTruthy();
    expect(screen.getByText('Choose the guardian.')).toBeTruthy();
    // Every problem is at a field: the form's message points there instead of repeating them.
    expect(screen.getByRole('alert').textContent).toBe(t.fixMarkedFields);
    await waitFor(() => expect(document.activeElement).toBe(name));
  });

  it('says what no field on the screen shows, with the server’s name for it', async () => {
    const user = userEvent.setup();
    render(
      <Person answer={() => refusal([issue('fullName', 'Name', 'Required.'), issue('homeBranchId', 'Home branch', 'Choose one of the options.'), issue('', '', 'Not expected here: colour.')])} />,
    );
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(`${t.fixFieldsAndThese} Home branch: Choose one of the options. Not expected here: colour.`);
    expect(screen.getByText('Required.')).toBeTruthy();
  });

  it('lets a problem go once its field is changed, and the message once every field shown was', async () => {
    const user = userEvent.setup();
    render(<Person answer={() => refusal([issue('fullName', 'Name', 'Enter at least 2 characters.'), issue('kind', 'Kind', 'Choose one of the options.')])} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter at least 2 characters.')).toBeTruthy();

    await user.type(screen.getByLabelText('Full name'), 'A');
    expect(screen.queryByText('Enter at least 2 characters.')).toBeNull();
    expect(screen.getByLabelText('Full name').getAttribute('aria-invalid')).toBe('false');
    expect(screen.getByText('Choose one of the options.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(t.fixMarkedFields);

    await user.selectOptions(screen.getByLabelText('Kind'), 'B');
    expect(screen.queryByText('Choose one of the options.')).toBeNull();
    expect(screen.queryByRole('alert')?.textContent ?? '').toBe('');
  });

  it('shows any other failure as before, as one message', async () => {
    const user = userEvent.setup();
    render(<Person answer={conflict} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That code is taken.');
    expect(screen.getByLabelText('Full name').getAttribute('aria-invalid')).toBe('false');
  });

  it('starts again at the next try: problems the server no longer finds go', async () => {
    const user = userEvent.setup();
    let tries = 0;
    render(<Person answer={() => (++tries === 1 ? refusal([issue('fullName', 'Name', 'Required.')]) : Promise.resolve())} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByText('Required.')).toBeNull());
    expect(screen.queryByRole('alert')?.textContent ?? '').toBe('');
  });
});

/** Controls that are not fields, as the console's forms have them: a picker, and rows of inputs that make a list. */
function Slabs({ answer }: { answer: () => Promise<void> }) {
  const [guardian, setGuardian] = useState<string | null>(null);
  const [slabs, setSlabs] = useState(['0', '0']);
  const { error, issues, submit } = useSubmit(answer);
  return (
    <Form onSubmit={submit} issues={issues}>
      <button type="button" onClick={() => setGuardian('m2')}>
        Pick Asha
      </button>
      <IssueAt name="guardianMemberId" value={guardian} />
      {slabs.map((from, i) => (
        <TextField key={i} name={`slabs.${i}.from`} label={`Slab ${i + 1} from`} value={from} onChange={(v) => setSlabs(slabs.map((x, j) => (j === i ? v : x)))} />
      ))}
      <button type="button" onClick={() => setSlabs([...slabs, ''])}>
        Add slab
      </button>
      <IssueAt name="slabs" value={slabs.length} error={slabs.length > 3 ? 'Four slabs at most.' : undefined} />
      <FormError error={error} />
      <button type="submit">Save</button>
    </Form>
  );
}

describe('problems with controls that are not fields', () => {
  it('lets a picker’s problem go once something else is picked', async () => {
    const user = userEvent.setup();
    render(<Slabs answer={() => refusal([issue('guardianMemberId', 'Guardian', 'The guardian must be an adult member.')])} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('The guardian must be an adult member.')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(t.fixMarkedFields);

    await user.click(screen.getByRole('button', { name: 'Pick Asha' }));
    expect(screen.queryByText('The guardian must be an adult member.')).toBeNull();
    expect(screen.queryByRole('alert')?.textContent ?? '').toBe('');
  });

  it('lets a list’s problem go once one of its rows changes, and every row’s once a row is added', async () => {
    const user = userEvent.setup();
    const answer = () => refusal([issue('slabs', 'Slab', 'Has two slabs starting at the same amount.'), issue('slabs.0.from', 'Slab 1 from', 'Enter a whole number.')]);
    render(<Slabs answer={answer} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Has two slabs starting at the same amount.')).toBeTruthy();
    await user.type(screen.getByLabelText('Slab 2 from'), '5');
    expect(screen.queryByText('Has two slabs starting at the same amount.')).toBeNull();
    // The other row's own problem stays: only the list's rule may hold now.
    expect(screen.getByText('Enter a whole number.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Has two slabs starting at the same amount.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Add slab' }));
    expect(screen.queryByText('Has two slabs starting at the same amount.')).toBeNull();
    expect(screen.queryByText('Enter a whole number.')).toBeNull();
    expect(screen.queryByRole('alert')?.textContent ?? '').toBe('');
  });

  it('shows the form’s own check first, as the shared fields do', async () => {
    const user = userEvent.setup();
    render(<Slabs answer={() => Promise.resolve()} />);
    await user.click(screen.getByRole('button', { name: 'Add slab' }));
    await user.click(screen.getByRole('button', { name: 'Add slab' }));
    expect(screen.getByText('Four slabs at most.')).toBeTruthy();
  });
});

describe('which problems a change lets go', () => {
  const issues = [
    issue('pt.slabs', 'PT slab', 'Has two slabs starting at the same amount.'),
    issue('pt.slabs.1.from', 'PT slab 2 from', 'Enter a whole number.'),
    issue('pt.februaryAmount', 'PT february amount', 'Enter a number.'),
    issue('options.1.priceMinor', 'Option 2 price', 'Enter ₹1 or more.'),
    issue('optionsNote', 'Options note', 'Required.'),
    issue('', '', 'Not expected here: colour.'),
  ];
  const open = (fields: FormFields) => fields.open(issues).elsewhere.map((i) => i.path);

  it('a field’s own problem and those of the lists it is in, not its neighbours’ or the whole input’s', () => {
    const fields = new FormFields();
    fields.edit(issues, 'pt.slabs.0.from');
    expect(open(fields)).toEqual(['pt.slabs.1.from', 'pt.februaryAmount', 'options.1.priceMinor', 'optionsNote', '']);
    fields.edit(issues, 'pt.slabs.1.from');
    expect(open(fields)).toEqual(['pt.februaryAmount', 'options.1.priceMinor', 'optionsNote', '']);
  });

  it('a list changed as a whole lets its items’ problems go: their places may have moved', () => {
    const fields = new FormFields();
    fields.edit(issues, 'options');
    expect(open(fields)).toEqual(['pt.slabs', 'pt.slabs.1.from', 'pt.februaryAmount', 'optionsNote', '']);
    expect(fields.at(issues, 'options.1.priceMinor')).toBeUndefined();
  });
});
