import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FirebaseError } from 'firebase/app';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Location } from '../data/inventory';
import { remember } from '../shared/remember';
import { useRouteFocus } from '../shared/useRouteFocus';
import { iv } from '../strings/invoice';
import { lt } from '../strings/library';
import { pu } from '../strings/purchasing';

// The Receive books page with the server faked at the Cloud Functions boundary.
interface Item {
  bookId?: string;
  book?: { isbn: string; ageGroup: string; readingLevel: string; genres: string[] };
  quantity: number;
  acquisitionCostMinor?: number;
  /** The purchase order's line the title is for (docs/PURCHASING.md §5). */
  poLineId?: string;
}
interface Sent {
  action: string;
  items: Item[];
  requestId: string;
  locationId?: string | null;
  condition?: string;
  bookId?: string;
}
const calls: Sent[] = [];
/** The server's answer to each call (a thrown error, a result, or a promise of either). */
let respond: (data: Sent) => unknown = () => undefined;

vi.mock('firebase/functions', () => ({
  httpsCallable: () => async (data: Sent) => {
    calls.push(data);
    const answer = await respond(data);
    if (answer instanceof Error) throw answer;
    return { data: answer };
  },
}));
vi.mock('../data/services', () => ({ services: () => ({ fns: {}, db: {} }) }));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ claims: { v: 1, sa: true, o: {} } }) }));
// Purchasing (docs/PURCHASING.md) is off unless a test switches it on.
const purchasing = vi.hoisted(() => ({ state: 'OFF' }));
vi.mock('../admin/Workspace', () => ({
  useWorkspace: () => ({
    org: { id: 'o1', type: 'CORPORATE' },
    branch: { id: 'b1', name: 'Central' },
    branches: [{ id: 'b1', name: 'Central', status: 'ACTIVE' }],
    branchName: (id: string) => id,
    moduleState: (key: string) => (key === 'purchasing' ? purchasing.state : 'ON'),
  }),
}));
const reads = vi.hoisted(() => ({ listLocations: vi.fn() }));
vi.mock('../data/inventory', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/inventory')>()), ...reads }));
/** What each ISBN turns out to be. */
const lookup = vi.hoisted(() => ({ of: (_isbn: string): unknown => null }));
vi.mock('../data/bulkBooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/bulkBooks')>()),
  lookupIsbn: async (isbn: string) => lookup.of(isbn),
}));
// The camera is stood in for by a button that "sees" one code.
const camera = vi.hoisted(() => ({ sees: '' }));
vi.mock('../admin/components/CameraScanner', () => ({
  CameraScanner: ({ onDetect, hint }: { onDetect: (text: string) => void; hint?: string }) => (
    <div>
      <p>{hint}</p>
      <button type="button" onClick={() => onDetect(camera.sees)}>
        Camera sees a code
      </button>
    </div>
  ),
}));

const { BulkAddBooksPage } = await import('../admin/catalogue/BulkAddBooks');

/** n valid ISBN-13s, starting at the `from`-th. */
function isbns(n: number, from = 1) {
  return Array.from({ length: n }, (_, i) => {
    const body = `978000${String(i + from).padStart(6, '0')}`;
    const sum = [...body].reduce((s, d, j) => s + Number(d) * (j % 2 ? 3 : 1), 0);
    return body + ((10 - (sum % 10)) % 10);
  });
}

/** A title already in the catalogue: receiving adds copies only. */
const inCatalogue = (isbn: string) => ({
  source: 'catalogue',
  title: `Book ${isbn}`,
  subtitle: '',
  authors: ['A. Writer'],
  publisher: null,
  year: null,
  isbn,
  language: 'en',
  synopsis: '',
  genres: [],
  subjects: [],
  coverUrl: null,
  existingBookId: `bk${isbn}`,
});
/** A title found in the public catalogues, new to ours. */
const found = (isbn: string, over: Record<string, unknown> = {}) => ({
  source: 'Google Books',
  title: `New ${isbn}`,
  subtitle: '',
  authors: ['A. Writer'],
  publisher: null,
  year: null,
  isbn,
  language: 'en',
  synopsis: '',
  genres: [],
  subjects: [],
  coverUrl: `https://books.google.com/${isbn}.jpg`,
  existingBookId: null,
  ...over,
});

/** Copies made of each title so far: a later delivery of the same title makes the next ones. */
const made = new Map<string, number>();

/** What copies-receive answers for the items it was sent. */
const received = (items: Item[]) => {
  const lines = items.map((it) => {
    const bookId = it.bookId ?? `new${it.book!.isbn}`;
    const from = made.get(bookId) ?? 0;
    made.set(bookId, from + it.quantity);
    return { bookId, from, quantity: it.quantity, isNew: !it.bookId };
  });
  return {
    received: lines.map((l) => ({
      bookId: l.bookId,
      title: l.bookId,
      isNew: l.isNew,
      codes: Array.from({ length: l.quantity }, (_, k) => `C-${l.bookId}-${l.from + k + 1}`),
      copyIds: Array.from({ length: l.quantity }, (_, k) => `cp-${l.bookId}-${l.from + k + 1}`),
    })),
    newTitles: items.flatMap((it) => (it.book ? [{ isbn: it.book.isbn, bookId: `new${it.book.isbn}`, code: `B-${it.book.isbn}` }] : [])),
    copies: lines.reduce((n, l) => n + l.quantity, 0),
    allocated: 0,
  };
};

const shelves: Location[] = [
  { id: 'A', code: 'FIC-1', label: 'Fiction', kind: 'SHELF', status: 'ACTIVE' },
  { id: 'OLD', code: 'OLD-1', label: 'Old bay', kind: 'SHELF', status: 'ARCHIVED' },
];
const shelfKey = remember.key('receiveShelf', 'o1', 'b1');

function open() {
  const user = userEvent.setup();
  const view = render(
    <MemoryRouter>
      <BulkAddBooksPage />
    </MemoryRouter>,
  );
  return { user, ...view };
}
const isbnField = (n: number) => screen.getByLabelText(lt.bulkIsbnLabel(n));
const fileInput = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[type="file"]')!;
const csv = (text: string, name = 'order.csv') => new File([text], name, { type: 'text/csv' });
const receiveCalls = () => calls.filter((c) => c.action === 'copies-receive');

beforeEach(() => {
  calls.length = 0;
  purchasing.state = 'OFF';
  made.clear();
  respond = (data) => received(data.items);
  lookup.of = inCatalogue;
  reads.listLocations.mockReset().mockResolvedValue([]);
  localStorage.clear();
});

describe('Receive books', () => {
  it('fills the rows from an uploaded order sheet: ISBNs, copies and prices, then receives them as typed', async () => {
    const [a, b] = isbns(2);
    const { user, container } = open();
    await user.upload(fileInput(container), csv(`ISBN,Quantity,Price\n${a},3,250\n${b},2,\n${a},1,\nnot an isbn,1,\n`));
    // Nothing is on the list until what was read has been checked; the row without an ISBN is shown as left out.
    const check = within(await screen.findByRole('dialog', { name: iv.checkTitle }));
    expect(isbnField(1)).toHaveValue('');
    expect(check.getByLabelText(iv.isbnOf(1))).toHaveValue(a);
    expect(check.getByLabelText(iv.priceOf(1))).toHaveValue('250');
    expect(check.getByText(iv.leftOutTitle(1))).toBeInTheDocument();
    await user.click(check.getByRole('button', { name: iv.submit(2, 6) }));
    expect(await screen.findByText(iv.done(2, 6, 1))).toBeInTheDocument();
    expect(isbnField(1)).toHaveValue(a);
    expect(isbnField(2)).toHaveValue(b);
    // The same ISBN twice in the sheet is one row with the copies added up.
    expect(screen.getByLabelText(lt.receiveCopiesRow(1))).toHaveValue('4');
    expect(screen.getByLabelText(lt.receiveCopiesRow(2))).toHaveValue('2');
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(6) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    expect(receiveCalls()[0].items.map((i) => i.quantity)).toEqual([4, 2]);
  });

  it('holds back a line until its ISBN and copies are put right, and leaves out the ones unticked', async () => {
    const [a, b, c] = isbns(3);
    const misprinted = `${a.slice(0, -1)}${(Number(a.slice(-1)) + 1) % 10}`;
    const { user, container } = open();
    await user.upload(fileInput(container), csv(`ISBN,Title,Quantity\n${misprinted},Paper Boats,2\n${b},Monsoon,\n${c},Lantern,1\n`));
    const check = within(await screen.findByRole('dialog', { name: iv.checkTitle }));
    // A number that fails its check digit is shown as printed, to be typed from the invoice; it is never guessed.
    expect(check.getByLabelText(iv.isbnOf(1))).toHaveValue(misprinted);
    expect(check.getByLabelText(iv.isbnOf(1))).toHaveAccessibleDescription(iv.check.isbnUnread);
    expect(check.getByText(iv.check.qtyMissing)).toBeInTheDocument();
    expect(check.getByText(iv.fix(2))).toBeInTheDocument();
    expect(check.getByRole('button', { name: iv.submit(1, 1) })).toBeDisabled();
    await user.click(check.getByLabelText(iv.onlyToCheck));
    expect(check.queryByLabelText(iv.isbnOf(3))).toBeNull();
    await user.clear(check.getByLabelText(iv.isbnOf(1)));
    await user.type(check.getByLabelText(iv.isbnOf(1)), a);
    await user.click(check.getByLabelText(iv.takeLine(2)));
    await user.click(check.getByRole('button', { name: iv.submit(2, 3) }));
    expect(await screen.findByText(iv.done(2, 3, 1))).toBeInTheDocument();
    expect([1, 2, 3].map((n) => (isbnField(n) as HTMLInputElement).value)).toEqual([a, c, '']);
  });

  it('asks before it counts books again: titles already on the list, and a file received from before', async () => {
    const [a, b] = isbns(2);
    const { user, container } = open();
    const text = `ISBN,Quantity\n${a},3\n${b},2\n`;
    await user.type(isbnField(1), a);
    await user.upload(fileInput(container), csv(text));
    let check = within(await screen.findByRole('dialog', { name: iv.checkTitle }));
    expect(check.getByText(iv.onList(1))).toBeInTheDocument();
    expect(check.getByRole('button', { name: iv.submit(2, 5) })).toBeDisabled();
    await user.click(check.getByLabelText(iv.againSkip));
    await user.click(check.getByRole('button', { name: iv.submit(1, 2) }));
    expect(screen.getByLabelText(lt.receiveCopiesRow(1))).toHaveValue('1');
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(3) }));
    await screen.findByText(lt.receiveDone(3, 2, 0, 0));
    await user.click(screen.getByRole('button', { name: lt.bulkClear }));

    // The list is empty, but books were received from this very file on this computer.
    await user.upload(fileInput(container), csv(text, 'copy of order.csv'));
    check = within(await screen.findByRole('dialog', { name: iv.checkTitle }));
    expect(check.getByText(/^Books were received from copy of order\.csv on /)).toBeInTheDocument();
    expect(check.getByRole('button', { name: iv.submit(2, 5) })).toBeDisabled();
    await user.click(check.getByLabelText(iv.sameFileYes));
    await user.click(check.getByRole('button', { name: iv.submit(2, 5) }));
    expect(await screen.findByText(iv.done(2, 5, 0))).toBeInTheDocument();
  });

  it('keeps what was read when the check is closed, and says why a file could not be read', async () => {
    const [a] = isbns(1);
    const { user, container } = open();
    await user.upload(fileInput(container), [csv(`ISBN\n${a}\n`), new File([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])], 'old.xlsx')]);
    let check = within(await screen.findByRole('dialog', { name: iv.checkTitle }));
    expect(check.getByText(iv.problemWith(['old.xlsx'], 'oldExcel'))).toHaveAttribute('role', 'alert');
    await user.clear(check.getByLabelText(iv.copiesOf(1)));
    await user.type(check.getByLabelText(iv.copiesOf(1)), '7');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isbnField(1)).toHaveValue('');
    expect(screen.getByText(iv.waiting(1))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: iv.review }));
    check = within(screen.getByRole('dialog', { name: iv.checkTitle }));
    expect(check.getByLabelText(iv.copiesOf(1))).toHaveValue('7');
    await user.click(check.getByRole('button', { name: iv.submit(1, 7) }));
    expect(screen.queryByText(iv.waiting(1))).toBeNull();
    expect(screen.getByLabelText(lt.receiveCopiesRow(1))).toHaveValue('7');
  });

  it('does not open over someone typing, can be stopped, and takes at most ten files', async () => {
    const [a] = isbns(1);
    const { user, container } = open();
    // A file that is read only when the test lets it.
    let asked = 0;
    let go = () => {};
    const slow = csv(`ISBN\n${a}\n`);
    const bytes = await slow.arrayBuffer();
    slow.arrayBuffer = () => {
      asked++;
      return new Promise((done) => (go = () => done(bytes)));
    };
    await user.upload(fileInput(container), slow);
    await user.click(screen.getByLabelText(lt.receivePrice));
    await waitFor(() => expect(screen.getByText(iv.opening('order.csv'))).toHaveAttribute('role', 'status'));
    await waitFor(() => expect(asked).toBe(1));
    go();
    expect(await screen.findByText(iv.waiting(1))).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByLabelText(lt.receivePrice)).toHaveFocus();
    await user.click(screen.getByRole('button', { name: iv.forget }));

    await user.upload(fileInput(container), slow);
    await waitFor(() => expect(asked).toBe(2));
    await user.click(screen.getByRole('button', { name: iv.stop }));
    expect(screen.getByText(iv.stopped)).toBeInTheDocument();
    go();

    await user.upload(
      fileInput(container),
      Array.from({ length: 11 }, (_, i) => csv(`ISBN\n${a}\n`, `${i}.csv`)),
    );
    expect(await screen.findByText(iv.tooManyFiles(11))).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(iv.waiting(1))).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not open or add anything while a delivery is being saved: nothing is lost', async () => {
    const [a, b] = isbns(2);
    const { user, container } = open();
    await user.type(isbnField(1), a);
    const submit = await screen.findByRole('button', { name: lt.receiveSubmit(1) });
    // A file that is still being read when the delivery is sent.
    let go = () => {};
    let asked = false;
    const slow = csv(`ISBN,Quantity\n${a},5\n${b},2\n`);
    const bytes = await slow.arrayBuffer();
    slow.arrayBuffer = () => {
      asked = true;
      return new Promise((done) => (go = () => done(bytes)));
    };
    await user.upload(fileInput(container), slow);
    await waitFor(() => expect(asked).toBe(true));
    let answer = () => {};
    respond = (data) => new Promise((done) => (answer = () => done(received(data.items))));
    await user.click(submit);
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    go();
    expect(await screen.findByText(iv.waiting(2))).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: iv.review })).toBeDisabled();
    answer();
    await screen.findByText(lt.receiveDone(1, 1, 0, 0));
    await user.click(screen.getByRole('button', { name: iv.review }));
    const check = within(screen.getByRole('dialog', { name: iv.checkTitle }));
    await user.click(check.getByLabelText(iv.againCount));
    await user.click(check.getByRole('button', { name: iv.submit(2, 7) }));
    respond = (data) => received(data.items);
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(7) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(2));
    expect(receiveCalls()[1].items.map((i) => i.quantity)).toEqual([5, 2]);
  });

  it('is not confirmed by a scanner, which ends each ISBN with Enter', async () => {
    const [a, b] = isbns(2);
    const misprinted = `${a.slice(0, -1)}${(Number(a.slice(-1)) + 1) % 10}`;
    const { user, container } = open();
    await user.upload(fileInput(container), csv(`ISBN,Quantity,Rate,Amount\n${misprinted},2,100,200\n${b},5,300,1200\n`));
    const check = within(await screen.findByRole('dialog', { name: iv.checkTitle }));
    expect(check.getByText(iv.check.figuresDisagree)).toBeInTheDocument();
    await user.clear(check.getByLabelText(iv.isbnOf(1)));
    await user.type(check.getByLabelText(iv.isbnOf(1)), `${a}{Enter}`);
    await user.type(check.getByLabelText(iv.copiesOf(1)), '{Enter}');
    expect(screen.getByRole('dialog', { name: iv.checkTitle })).toBeInTheDocument();
    expect(isbnField(1)).toHaveValue('');
    await user.click(check.getByRole('button', { name: iv.submit(2, 7) }));
    expect(isbnField(1)).toHaveValue(a);
  });

  it('gives the keyboard back to the button after stopping and after forgetting', async () => {
    const [a] = isbns(1);
    const { user, container } = open();
    const slow = csv(`ISBN\n${a}\n`);
    slow.arrayBuffer = () => new Promise(() => {});
    await user.upload(fileInput(container), slow);
    await user.click(await screen.findByRole('button', { name: iv.stop }));
    await waitFor(() => expect(screen.getByRole('button', { name: iv.add })).toHaveFocus());
    await user.upload(fileInput(container), csv(`ISBN\n${a}\n`));
    await screen.findByRole('dialog', { name: iv.checkTitle });
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: iv.forget }));
    await waitFor(() => expect(screen.getByRole('button', { name: iv.add })).toHaveFocus());
  });

  it('receives a row of more than 50 copies in several calls, a new title by its number once it is made', async () => {
    lookup.of = (isbn) => found(isbn, { coverUrl: null });
    const [a, b] = isbns(2);
    const { user, container } = open();
    await user.upload(fileInput(container), csv(`ISBN,Quantity\n${a},120\n${b},2\n`));
    await user.click(within(await screen.findByRole('dialog', { name: iv.checkTitle })).getByRole('button', { name: iv.submit(2, 122) }));
    // The third call fails: 100 copies are in, and only the rest is left on the row.
    respond = (data) => (calls.length === 3 ? new FirebaseError('functions/failed-precondition', 'That shelf is closed.') : received(data.items));
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(122) }));
    expect(await screen.findByText('That shelf is closed.')).toBeInTheDocument();
    expect(receiveCalls().map((c) => c.items.map((i) => [i.bookId ?? i.book!.isbn, i.quantity]))).toEqual([
      [
        [a, 50],
        [b, 2],
      ],
      [[`new${a}`, 50]],
      [[`new${a}`, 20]],
    ]);
    expect(screen.getByLabelText(lt.receiveCopiesRow(1))).toHaveValue('20');
    expect(screen.getByText(lt.receiveSoFar(100))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: lt.receiveSubmit(20) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(4));
    expect(receiveCalls()[3].requestId).toBe(receiveCalls()[2].requestId);
    expect(new Set(receiveCalls().map((c) => c.requestId)).size).toBe(3);
    expect(await screen.findByRole('link', { name: lt.receiveLabels(122) })).toBeInTheDocument();
  });

  it('says how many copies a row can have instead of only turning red', async () => {
    const { user } = open();
    await user.type(isbnField(1), `${isbns(1)[0]}{Enter}`);
    const copies = screen.getByLabelText(lt.receiveCopiesRow(1));
    await user.clear(copies);
    await user.type(copies, '1001');
    expect(copies).toHaveAccessibleDescription(lt.receiveQuantityBad(1000));
    expect(screen.getByRole('button', { name: lt.receiveSubmit(0) })).toBeDisabled();
  });

  it('keeps the printed title for a book nobody knows, and looks up again all that failed', async () => {
    const [a, b, c] = isbns(3);
    lookup.of = (isbn) => {
      if (isbn === a) return null;
      throw new Error('offline');
    };
    const { user, container } = open();
    await user.upload(fileInput(container), csv(`ISBN,Title,Quantity\n${a},Paper Boats,1\n${b},Monsoon,1\n${c},Lantern,1\n`));
    await user.click(within(await screen.findByRole('dialog', { name: iv.checkTitle })).getByRole('button', { name: iv.submit(3, 3) }));
    await waitFor(() => expect(screen.getByLabelText(lt.receiveTitleRow(1))).toHaveValue('Paper Boats'));
    const again = await screen.findByRole('button', { name: iv.lookAgain(2) });
    lookup.of = inCatalogue;
    await user.click(again);
    expect(await screen.findByText(`Book ${b}`)).toBeInTheDocument();
    expect(screen.getByText(`Book ${c}`)).toBeInTheDocument();
  });

  it('takes an invoice of 300 titles', async () => {
    const all = isbns(300);
    const { user, container } = open();
    await user.upload(fileInput(container), csv(`ISBN,Quantity\n${all.map((i) => `${i},2`).join('\n')}\n`));
    await user.click(within(await screen.findByRole('dialog', { name: iv.checkTitle })).getByRole('button', { name: iv.submit(300, 600) }));
    const receive = await screen.findByRole('button', { name: lt.receiveSubmit(600) }, { timeout: 15000 });
    await user.click(receive);
    await screen.findByText(lt.receiveDone(600, 300, 0, 0), {}, { timeout: 15000 });
    // 25 titles a call, every one once.
    expect(receiveCalls()).toHaveLength(12);
    expect(new Set(receiveCalls().flatMap((c) => c.items.map((i) => i.bookId))).size).toBe(300);
  });

  it('keeps the titles a committed call received when a later call fails, and retries only the rest', async () => {
    const { user } = open();
    await user.click(isbnField(1));
    await user.paste(isbns(27).join('\n'));
    const submit = await screen.findByRole('button', { name: lt.receiveSubmit(27) });

    // 27 titles go in two calls (25 + 2): the first goes through, the second is refused.
    respond = (data) => (calls.length === 2 ? new FirebaseError('functions/failed-precondition', 'That shelf is closed.') : received(data.items));
    await user.click(submit);
    expect(await screen.findByText('That shelf is closed.')).toHaveAttribute('role', 'alert');
    expect(calls.map((c) => c.items.length)).toEqual([25, 2]);
    // The 25 received titles are marked done; only the last two are still to receive.
    expect(screen.getAllByRole('link', { name: /^1 copy: C-bk/ })).toHaveLength(25);
    expect(screen.getByText(lt.receiveDone(25, 25, 0, 0), { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: lt.receiveLabels(25) })).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: lt.receiveSubmit(2) });

    // Retrying sends only the two that weren't received, under that call's requestId.
    respond = (data) => received(data.items);
    await user.click(retry);
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2].items.map((i) => i.bookId)).toEqual(calls[1].items.map((i) => i.bookId));
    expect(calls[2].requestId).toBe(calls[1].requestId);
    expect(calls[2].requestId).not.toBe(calls[0].requestId);
    await waitFor(() => expect(screen.getAllByRole('link', { name: /^1 copy: C-bk/ })).toHaveLength(27));
    expect(screen.getByRole('button', { name: lt.receiveSubmit(0) })).toBeDisabled();
    // The labels are for everything received, not only for what the retry brought.
    const labels = screen.getByRole('link', { name: lt.receiveLabels(27) });
    expect(labels.getAttribute('href')).toContain(`cp-bk${isbns(1)[0]}-1`);
    expect(labels.getAttribute('href')).toContain(`cp-bk${isbns(27)[26]}-1`);
  });

  it('shows the result and the labels at once, and fetches the covers behind, three at a time', async () => {
    lookup.of = (isbn) => found(isbn);
    const covers: ((answer: unknown) => void)[] = [];
    respond = (data) => (data.action === 'books-setCover' ? new Promise((answer) => covers.push(answer)) : received(data.items));
    const coverCalls = () => calls.filter((c) => c.action === 'books-setCover');
    const { user } = open();
    await user.click(isbnField(1));
    await user.paste(isbns(5, 101).join('\n'));
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(5) }));

    // Nothing waits for the covers: the result, the labels and the next row are there while they are fetched.
    expect(await screen.findByText(lt.receiveDone(5, 5, 5, 0))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: lt.receiveLabels(5) })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: lt.bulkAddRow })).toBeEnabled();
    await waitFor(() => expect(isbnField(6)).toHaveFocus());
    expect(isbnField(6)).toBeEnabled();
    expect(screen.getByText(lt.bulkCovers(0, 5))).toHaveAttribute('role', 'status');
    await waitFor(() => expect(coverCalls()).toHaveLength(3));
    expect(new Set(coverCalls().map((c) => c.bookId)).size).toBe(3);

    // One that can't be fetched is passed over quietly, and the next one starts.
    covers[0](new FirebaseError('functions/permission-denied', 'Not allowed.'));
    expect(await screen.findByText(lt.bulkCovers(1, 5))).toBeInTheDocument();
    await waitFor(() => expect(coverCalls()).toHaveLength(4));
    covers[1]({});
    covers[2]({});
    await waitFor(() => expect(coverCalls()).toHaveLength(5));
    expect(screen.getByText(lt.bulkCovers(3, 5))).toBeInTheDocument();
    covers[3]({});
    covers[4]({});
    await waitFor(() => expect(screen.queryByText(/^Adding covers/)).toBeNull());
    expect(coverCalls()).toHaveLength(5);
    expect(screen.queryByText('Not allowed.')).toBeNull();
  });

  it('opens with the cursor in the first ISBN field, moves it on after a delivery, and takes the same title again', async () => {
    function Shell() {
      useRouteFocus('main');
      return (
        <main id="main">
          <BulkAddBooksPage />
        </main>
      );
    }
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Shell />
      </MemoryRouter>,
    );
    // The one field the page names for the first focus.
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);
    await waitFor(() => expect(isbnField(1)).toHaveFocus());

    const [isbn] = isbns(1);
    await user.keyboard(`${isbn}{Enter}`);
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(1) }));
    await screen.findByText(lt.receiveDone(1, 1, 0, 0));
    // Row 1 is done; the next scan goes into row 2 without a click.
    await waitFor(() => expect(isbnField(2)).toHaveFocus());
    expect(isbnField(2)).toHaveAttribute('data-autofocus');
    expect(document.querySelectorAll('[data-autofocus]')).toHaveLength(1);

    // The same title in the next carton is a new line, not "already in row 1".
    await user.keyboard(`${isbn}{Enter}`);
    expect(await screen.findByRole('button', { name: lt.receiveSubmit(1) })).toBeEnabled();
    expect(screen.queryByText(lt.bulkRepeat(1))).toBeNull();
    await user.click(screen.getByRole('button', { name: lt.receiveSubmit(1) }));
    // Both cartons' labels are offered together.
    expect(await screen.findByRole('link', { name: lt.receiveLabels(2) })).toBeInTheDocument();
    expect(receiveCalls()).toHaveLength(2);

    // A fresh list starts in row 1, and the labels go with the old one.
    await user.click(screen.getByRole('button', { name: lt.bulkClear }));
    await waitFor(() => expect(isbnField(1)).toHaveFocus());
    expect(isbnField(1)).toHaveValue('');
    expect(screen.queryByRole('link', { name: lt.receiveLabels(2) })).toBeNull();
  });

  it('leaves the cursor where it is when the delivery could not be saved', async () => {
    respond = () => new FirebaseError('functions/failed-precondition', 'That shelf is closed.');
    const { user } = open();
    await user.type(isbnField(1), `${isbns(1)[0]}{Enter}`);
    const submit = await screen.findByRole('button', { name: lt.receiveSubmit(1) });
    await user.click(submit);
    expect(await screen.findByText('That shelf is closed.')).toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(isbnField(2)).not.toHaveFocus();
  });

  it('offers the shelf last used at the branch again and sends it, but never a price or a condition', async () => {
    reads.listLocations.mockResolvedValue(shelves);
    localStorage.setItem(shelfKey, JSON.stringify('A'));
    const first = open();
    const shelf = screen.getByLabelText(lt.location) as HTMLSelectElement;
    await waitFor(() => expect(shelf).toHaveValue('A'));
    expect(screen.getByLabelText(lt.condition)).toHaveValue('NEW');
    expect(screen.getByLabelText(lt.receivePrice)).toHaveValue('');
    await first.user.type(isbnField(1), `${isbns(1)[0]}{Enter}`);
    // The shelf is named next to the button that confirms the delivery.
    expect(await screen.findByText(lt.receiveOnto('FIC-1'), { exact: false })).toBeInTheDocument();
    await first.user.click(await screen.findByRole('button', { name: lt.receiveSubmit(1) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    expect(receiveCalls()[0]).toMatchObject({ locationId: 'A', condition: 'NEW' });

    // Picking "not shelved" is remembered too; a price and a condition are not.
    await first.user.selectOptions(shelf, '');
    expect(localStorage.getItem(shelfKey)).toBeNull();
    await first.user.selectOptions(shelf, 'A');
    await first.user.selectOptions(screen.getByLabelText(lt.condition), 'FAIR');
    await first.user.type(screen.getByLabelText(lt.receivePrice), '250');
    first.unmount();
    open();
    await waitFor(() => expect(screen.getByLabelText(lt.location)).toHaveValue('A'));
    expect(screen.getByLabelText(lt.condition)).toHaveValue('NEW');
    expect(screen.getByLabelText(lt.receivePrice)).toHaveValue('');
  });

  it('drops a remembered shelf that is no longer in use', async () => {
    reads.listLocations.mockResolvedValue(shelves);
    localStorage.setItem(shelfKey, JSON.stringify('OLD'));
    const { user } = open();
    await waitFor(() => expect(reads.listLocations).toHaveBeenCalled());
    await user.type(isbnField(1), `${isbns(1)[0]}{Enter}`);
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(1) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    expect(screen.getByLabelText(lt.location)).toHaveValue('');
    expect(receiveCalls()[0].locationId).toBeNull();
  });

  it('starts new titles from the choices last made, and sends them', async () => {
    localStorage.setItem(remember.key('newTitles'), JSON.stringify({ ageGroup: 'CHILDREN', readingLevel: 'BEGINNER', genre: 'COMICS', price: '99' }));
    lookup.of = (isbn) => found(isbn, { coverUrl: null });
    const { user } = open();
    const titles = within(screen.getByRole('group', { name: lt.receiveNewTitles }));
    expect(titles.getByLabelText(lt.ageGroup)).toHaveValue('CHILDREN');
    expect(titles.getByLabelText(lt.readingLevel)).toHaveValue('BEGINNER');
    expect(titles.getByLabelText(lt.bulkGenre)).toHaveValue('COMICS');
    const [isbn] = isbns(1, 201);
    await user.type(isbnField(1), `${isbn}{Enter}`);
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(1) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    expect(receiveCalls()[0].items[0].book).toMatchObject({ isbn, ageGroup: 'CHILDREN', readingLevel: 'BEGINNER', genres: ['COMICS'] });

    // A choice made here is kept for next time.
    await user.selectOptions(titles.getByLabelText(lt.readingLevel), 'ADVANCED');
    expect(JSON.parse(localStorage.getItem(remember.key('newTitles'))!)).toMatchObject({ ageGroup: 'CHILDREN', readingLevel: 'ADVANCED', genre: 'COMICS' });
  });

  it("guesses a row's age group from the book details, and keeps a guess or a hand-picked one when the page's choice changes", async () => {
    const [kids, plain, other] = isbns(3, 301);
    lookup.of = (isbn) => found(isbn, { coverUrl: null, ageGroup: isbn === kids ? 'CHILDREN' : null });
    const { user } = open();
    await user.click(isbnField(1));
    await user.paste([kids, plain, other].join('\n'));
    const age = (n: number) => screen.getByLabelText(`${lt.ageGroup}, row ${n}`) as HTMLSelectElement;
    await waitFor(() => expect(age(1)).toHaveValue('CHILDREN'));
    expect(screen.getAllByText(lt.bulkAgeGuessed)).toHaveLength(1);
    expect(age(2)).toHaveValue('ADULTS');

    // Row 3 is set by hand; then the choice for the whole page changes.
    await user.selectOptions(age(3), 'CHILDREN');
    await user.selectOptions(within(screen.getByRole('group', { name: lt.receiveNewTitles })).getByLabelText(lt.ageGroup), 'TEENS');
    expect(age(1)).toHaveValue('CHILDREN');
    expect(age(2)).toHaveValue('TEENS');
    expect(age(3)).toHaveValue('CHILDREN');

    // Another ISBN typed over the guessed row: the guess goes with the book it was for.
    await user.clear(isbnField(1));
    await user.type(isbnField(1), isbns(1, 310)[0]);
    await waitFor(() => expect(age(1)).toHaveValue('TEENS'));
    expect(screen.queryByText(lt.bulkAgeGuessed)).toBeNull();
  });

  it('takes ISBNs read by the camera: a new one fills the first empty row, a repeat counts a copy, anything else is refused', async () => {
    const [a, b] = isbns(2, 401);
    const { user } = open();
    await user.click(screen.getByRole('button', { name: lt.receiveCamera }));
    expect(screen.getByRole('button', { name: lt.receiveCamera })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(lt.camHintIsbn)).toBeInTheDocument();
    const sees = async (code: string) => {
      camera.sees = code;
      await user.click(screen.getByRole('button', { name: 'Camera sees a code' }));
    };
    await sees(a);
    expect(isbnField(1)).toHaveValue(a);
    expect(await screen.findByText(`Book ${a}`)).toBeInTheDocument();
    await sees(b);
    expect(isbnField(2)).toHaveValue(b);

    // The first book again, although its row is above the next empty one.
    await sees(a);
    expect(screen.getByLabelText(lt.receiveCopiesRow(1))).toHaveValue('2');
    expect(screen.getByText(lt.receiveBumped(1, '2'))).toBeInTheDocument();
    expect(isbnField(3)).toHaveValue('');

    // A price sticker or a copy label is not an ISBN.
    await sees('C-000123');
    expect(screen.getByText(lt.camNotIsbn)).toBeInTheDocument();
    expect(isbnField(3)).toHaveValue('');
    expect(await screen.findByRole('button', { name: lt.receiveSubmit(3) })).toBeEnabled();
  });
});

describe('Receive books against a purchase order', () => {
  it('fills the rows with what is still to come, sends each book with its line, and says what the order counted', async () => {
    const [a, b, c] = isbns(3);
    purchasing.state = 'ON';
    const order = {
      orderId: 'po1',
      number: 'PO-2026-00001',
      vendor: 'Lotus Books',
      orderDate: '2026-12-10',
      expectedOn: null,
      status: 'SENT',
      lines: [
        { lineId: 'L1', bookId: `bk${a}`, isbn: a, title: 'One', author: '', quantity: 5, receivedQty: 2, toCome: 3, unitPriceMinor: 25000, discountBp: 1000 },
        { lineId: 'L2', bookId: null, isbn: b, title: 'Two', author: '', quantity: 2, receivedQty: 0, toCome: 2, unitPriceMinor: 19900, discountBp: 0 },
      ],
    };
    respond = (data) => {
      if (data.action === 'purchasing-receivable') return { orders: [order] };
      if (data.action === 'copies-receive') return { ...received(data.items), order: { orderId: 'po1', number: 'PO-2026-00001', status: 'PARTLY_RECEIVED', received: [] } };
      return undefined;
    };
    lookup.of = (isbn) => (isbn === b ? found(isbn) : inCatalogue(isbn));
    const { user } = open();
    await user.selectOptions(await screen.findByLabelText(pu.receiveAgainst), 'po1');
    await user.click(screen.getByRole('button', { name: pu.fillFromOrder }));
    expect(await screen.findByText(pu.orderFilled(2))).toBeInTheDocument();
    expect(isbnField(1)).toHaveValue(a);
    expect(isbnField(2)).toHaveValue(b);
    expect(screen.getByLabelText(lt.receiveCopiesRow(1))).toHaveValue('3');
    // A title not on the order comes in the same delivery, without a line.
    await user.click(isbnField(3));
    await user.paste(c);
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(6) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    const sentCall = receiveCalls()[0] as Sent & { purchaseOrderId?: string; excessReason?: string };
    expect(sentCall).toMatchObject({ purchaseOrderId: 'po1', excessReason: '' });
    // The price paid is the line's price after its discount.
    expect(sentCall.items.map((i) => [i.poLineId, i.quantity, i.acquisitionCostMinor])).toEqual([
      ['L1', 3, 22500],
      ['L2', 2, 19900],
      [undefined, 1, 0],
    ]);
    expect(await screen.findByText(pu.orderCounted('PO-2026-00001', pu.status.PARTLY_RECEIVED), { exact: false })).toBeInTheDocument();
  });

  it('finds a title’s line by the title as well, so an ISBN corrected in the catalogue since the order still counts', async () => {
    const [a, old] = isbns(2);
    purchasing.state = 'ON';
    const order = {
      orderId: 'po1',
      number: 'PO-2026-00001',
      vendor: 'Lotus Books',
      orderDate: '2026-12-10',
      expectedOn: null,
      status: 'SENT',
      lines: [{ lineId: 'L1', bookId: `bk${a}`, isbn: old, title: 'One', author: '', quantity: 2, receivedQty: 0, toCome: 2, unitPriceMinor: 25000, discountBp: 0 }],
    };
    respond = (data) => {
      if (data.action === 'purchasing-receivable') return { orders: [order] };
      if (data.action === 'copies-receive') return { ...received(data.items), order: { orderId: 'po1', number: 'PO-2026-00001', status: 'RECEIVED', received: [] } };
      return undefined;
    };
    lookup.of = (isbn) => inCatalogue(isbn);
    const { user } = open();
    await user.selectOptions(await screen.findByLabelText(pu.receiveAgainst), 'po1');
    await user.click(isbnField(1));
    await user.paste(a);
    await user.click(await screen.findByRole('button', { name: lt.receiveSubmit(1) }));
    await waitFor(() => expect(receiveCalls()).toHaveLength(1));
    expect(receiveCalls()[0].items.map((i) => [i.bookId, i.poLineId])).toEqual([[`bk${a}`, 'L1']]);
  });

  it('offers no order where Purchasing is off', async () => {
    open();
    expect(await screen.findByLabelText(lt.bulkIsbnLabel(1))).toBeInTheDocument();
    expect(screen.queryByLabelText(pu.receiveAgainst)).toBeNull();
    expect(calls.filter((c) => c.action === 'purchasing-receivable')).toHaveLength(0);
  });
});
