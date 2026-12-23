import { act, render, screen, waitFor } from '@testing-library/react';
import { createHash, createHmac } from 'node:crypto';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerSheet } from '../admin/people/AttendanceRegister';
import type { Register } from '../data/attendance';
import { cardKey, KIOSK_KEY_STORE, KIOSK_PAIRING_STORE, KIOSK_QUEUE_STORE, KIOSK_ROSTER_STORE, KIOSK_STATE_STORE, newScan, queuedScans, staffCardQr, TEST_CARD } from '../data/kiosk';
import { KioskPage } from '../kiosk/KioskPage';
import { atx } from '../strings/attendance';

// The check-in kiosk page (docs/HRMS.md §8, D140) with /api/kiosk faked: no one is signed in, only the kiosk's key.

const SECRET = 'A'.repeat(43);
const KEY = `org1.kiosk1.${SECRET}`;
// A card printed before the StoryMaze name; NEW_CARD is the same person's card as printed from 2026-12-22 on.
const CARD = 'STORIES-STAFF:ABCDEFGHJKLM';
const NEW_CARD = 'STORYMAZE-STAFF:ABCDEFGHJKLM';
// The roster names a card by SHA-256 of `kioskId:code` (functions/src/hr/kioskScans.ts rosterCardKey).
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const NOW = Date.parse('2026-12-19T09:12:00+05:30');

type Call = { url: string; method: string; key: string | null; body: unknown };
let calls: Call[];
let answer: (c: Call) => { status: number; body: unknown };
let offline = false;

const state = (asleep = false) => ({
  ok: true,
  kiosk: { id: 'kiosk1', name: 'Front door', branchName: 'Central' },
  org: { name: 'StoryMaze Corporate', shortName: 'StoryMaze', color: '#1f6f8b', logoUrl: null },
  now: NOW,
  sleep: { mode: 'HOURS', asleep, until: asleep ? NOW + 3_600_000 : null, wakeMinutes: 10 },
});
const roster = {
  ok: true,
  people: [
    { id: 'e1', name: 'Asha', photoUrl: null, card: null as string | null, in: false },
    { id: 'e2', name: 'Ravi', photoUrl: null, card: null as string | null, in: false },
  ],
};

beforeEach(() => {
  calls = [];
  offline = false;
  roster.people[0].card = sha(`kiosk1:${CARD.slice('STORIES-STAFF:'.length)}`);
  answer = (c) =>
    c.method === 'POST'
      ? { status: 200, body: { ok: true, name: 'Asha', photoUrl: null, punch: 'IN', at: NOW, late: true, lateMinutes: 12, date: '2026-12-19' } }
      : c.url.includes('roster')
        ? { status: 200, body: roster }
        : { status: 200, body: state() };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? 'GET', key: (init.headers as Record<string, string> | undefined)?.['X-Kiosk-Key'] ?? null, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    if (offline) throw new TypeError('Failed to fetch');
    const { status, body } = answer(c);
    return { ok: status < 400, status, json: async () => body } as Response;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

const show = () =>
  render(
    <MemoryRouter>
      <KioskPage />
    </MemoryRouter>,
  );

describe('the check-in kiosk page', () => {
  it('without a key, says how a manager sets the device up, and asks nothing of the server', () => {
    show();
    expect(screen.getByRole('heading', { level: 1, name: atx.kioskNotSetUpTitle })).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('shows the branch and first names; a name and a PIN check the person in, with a friendly answer', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const user = userEvent.setup();
    show();
    expect(await screen.findByRole('button', { name: 'Asha' })).toBeInTheDocument();
    expect(screen.getByText('Central · Front door')).toBeInTheDocument();
    expect(calls.every((c) => c.key === KEY)).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Asha' }));
    expect(screen.getByRole('heading', { level: 2, name: atx.enterPin('Asha') })).toBeInTheDocument();
    const ok = screen.getByRole('button', { name: atx.okPin });
    for (const d of ['2', '5', '8']) await user.click(screen.getByRole('button', { name: atx.digit(d) }));
    expect(ok).toBeDisabled();
    await user.click(screen.getByRole('button', { name: atx.digit('0') }));
    await user.click(ok);
    // With its own id: sent twice, it counts once.
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { employeeId: 'e1', pin: '2580', scanId: expect.any(String) } });
    expect(await screen.findByText(/^Good morning, Asha! Checked in at 9:12/)).toBeInTheDocument();
    expect(screen.getByText(atx.lateNote(12))).toBeInTheDocument();
  });

  it('a wrong PIN says so in plain words and empties the dots', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    answer = (c) =>
      c.method === 'POST'
        ? { status: 409, body: { ok: false, reason: 'PIN_WRONG', error: "That PIN isn't right. 4 tries left." } }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: state() };
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Ravi' }));
    for (const d of ['1', '3', '5', '7']) await user.click(screen.getByRole('button', { name: atx.digit(d) }));
    await user.click(screen.getByRole('button', { name: atx.okPin }));
    // (The camera's own note says it isn't there: this test browser has none.)
    expect(await screen.findByText("That PIN isn't right. 4 tries left.")).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('status', { name: atx.pinDigits(0) })).toBeInTheDocument();
  });

  it('a kiosk switched off forgets its key and says so', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    answer = () => ({ status: 401, body: { ok: false, reason: 'KIOSK_OFF', error: 'This kiosk was switched off.' } });
    show();
    expect(await screen.findByText(atx.kioskWasOff)).toBeInTheDocument();
    expect(localStorage.getItem(KIOSK_KEY_STORE)).toBeNull();
  });

  it('where the branch checks where staff check in, each punch sends where the tablet is', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const getCurrentPosition = vi.fn((ok: PositionCallback, _fail?: PositionErrorCallback | null, _options?: PositionOptions) =>
      ok({ coords: { latitude: 12.97, longitude: 77.59, accuracy: 30 } } as GeolocationPosition),
    );
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });
    answer = (c) =>
      c.method === 'POST'
        ? { status: 409, body: { ok: false, reason: 'KIOSK_AWAY', error: 'This device is about 8 km from Central.' } }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: { ...state(), needsPosition: true } };
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Asha' }));
    for (const d of ['2', '5', '8', '0']) await user.click(screen.getByRole('button', { name: atx.digit(d) }));
    await user.click(screen.getByRole('button', { name: atx.okPin }));
    expect(await screen.findByText('This device is about 8 km from Central.')).toHaveAttribute('role', 'alert');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { employeeId: 'e1', pin: '2580', position: { lat: 12.97, lng: 77.59, accuracy: 30 } } });
    // A tablet stays put: a position found in the last few minutes will do.
    expect(getCurrentPosition.mock.calls[0][2]).toMatchObject({ maximumAge: 10 * 60_000 });
    // Being away is no reason to forget the key.
    expect(localStorage.getItem(KIOSK_KEY_STORE)).toBe(KEY);
  });

  it('an organization paused for now keeps its key and says so', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    answer = () => ({ status: 409, body: { ok: false, reason: 'ORG_INACTIVE', error: 'Check-in here is paused for now. Ask a manager.' } });
    show();
    expect(await screen.findByText('Check-in here is paused for now. Ask a manager.')).toBeInTheDocument();
    expect(localStorage.getItem(KIOSK_KEY_STORE)).toBe(KEY);
    expect(screen.queryByText(atx.kioskWasOff)).not.toBeInTheDocument();
  });

  it('pairs from the link opened on the tablet: the secret is made here and the key kept on this device only', async () => {
    window.history.replaceState(null, '', `/kiosk#pair=org1.kiosk1.${'f'.repeat(64)}`);
    answer = (c) =>
      c.url.includes('part=pair') ? { status: 200, body: { ok: true, orgId: 'org1', kioskId: 'kiosk1' } } : c.url.includes('roster') ? { status: 200, body: roster } : { status: 200, body: state() };
    show();
    expect(await screen.findByRole('button', { name: 'Asha' })).toBeInTheDocument();
    const pair = calls[0];
    expect(pair).toMatchObject({ method: 'POST', key: null, body: { pair: `org1.kiosk1.${'f'.repeat(64)}`, secret: expect.stringMatching(/^[\w-]{43}$/) } });
    expect(localStorage.getItem(KIOSK_KEY_STORE)).toBe(`org1.kiosk1.${(pair.body as { secret: string }).secret}`);
    // The link works once: it leaves the address at once.
    expect(window.location.hash).toBe('');
    expect(calls.slice(1).every((c) => c.key === localStorage.getItem(KIOSK_KEY_STORE))).toBe(true);
  });

  it('a pairing link that no longer works says so, and the tablet stays unpaired', async () => {
    window.history.replaceState(null, '', `/kiosk#pair=org1.kiosk1.${'f'.repeat(64)}`);
    answer = () => ({ status: 410, body: { ok: false, reason: 'PAIR_LINK_OFF', error: 'This pairing link no longer works. Make a new one on the Devices page.' } });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('This pairing link no longer works.');
    expect(localStorage.getItem(KIOSK_KEY_STORE)).toBeNull();
    expect(screen.getByRole('button', { name: atx.scanPairCode })).toBeInTheDocument();
  });

  it('a staff card scan is signed by the kiosk when it is made, and answered', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    expect(screen.getByRole('heading', { level: 1, name: atx.scanCard })).toBeInTheDocument();
    // A USB scanner types the card and Enter.
    await user.keyboard(`${CARD}{Enter}`);
    expect(await screen.findByText(/^Good morning, Asha! Checked in at 9:12/)).toBeInTheDocument();
    const sent = calls.at(-1)!.body as { card: string; scanId: string; at: number; sentAt: number; sig: string };
    expect(sent).toMatchObject({ card: CARD, scanId: expect.any(String), at: expect.any(Number), sentAt: expect.any(Number) });
    expect(sent.sig).toBe(createHmac('sha256', SECRET).update(`kiosk1\n${sent.scanId}\n${CARD}\n${sent.at}`).digest('base64url'));
  });

  // 2026-12-22: new cards carry the StoryMaze prefix; the kiosk takes them and every card printed before (docs/HRMS.md §8).
  it('a card with the StoryMaze prefix is taken the same way as one printed before it', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    await user.keyboard(`${NEW_CARD}{Enter}`);
    expect(await screen.findByText(/^Good morning, Asha! Checked in at 9:12/)).toBeInTheDocument();
    const sent = calls.at(-1)!.body as { card: string; scanId: string; at: number; sig: string };
    expect(sent.card).toBe(NEW_CARD);
    expect(sent.sig).toBe(createHmac('sha256', SECRET).update(`kiosk1\n${sent.scanId}\n${NEW_CARD}\n${sent.at}`).digest('base64url'));
    // Both name the same person in the kiosk's list of names; anything else is not a staff card.
    expect(await cardKey('kiosk1', NEW_CARD)).toBe(sha('kiosk1:ABCDEFGHJKLM'));
    expect(await cardKey('kiosk1', CARD)).toBe(sha('kiosk1:ABCDEFGHJKLM'));
    expect(await cardKey('kiosk1', 'STORYMAZE:ABCDEFGHJKLM')).toBeNull();
    expect(await cardKey('kiosk1', 'ABCDEFGHJKLM')).toBeNull();
  });

  it('without internet, a card scan is answered at once from the names, kept, and sent once the internet is back', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    offline = true;
    await user.keyboard(`${CARD}{Enter}`);
    expect(await screen.findByText(/^Good morning, Asha! Checked in at/)).toBeInTheDocument();
    expect(screen.getByText(atx.savedOffline)).toBeInTheDocument();
    expect(screen.getByText(atx.waitingScans(1))).toBeInTheDocument();
    const kept = queuedScans();
    expect(kept).toEqual([expect.objectContaining({ card: CARD, sig: expect.any(String) })]);
    offline = false;
    const before = calls.length;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(localStorage.getItem(KIOSK_QUEUE_STORE)).toBeNull());
    expect(calls.slice(before).find((c) => c.method === 'POST')).toMatchObject({ body: { scanId: kept[0].scanId, at: kept[0].at, sig: kept[0].sig, sentAt: expect.any(Number) } });
    expect(screen.queryByText(atx.waitingScans(1))).not.toBeInTheDocument();
  });

  it('a PIN needs the internet: offline, the kiosk asks for the card instead', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Ravi' }));
    offline = true;
    for (const d of ['2', '5', '8', '0']) await user.click(screen.getByRole('button', { name: atx.digit(d) }));
    await user.click(screen.getByRole('button', { name: atx.okPin }));
    expect(await screen.findByText(atx.pinNeedsInternet)).toHaveAttribute('role', 'alert');
    expect(queuedScans()).toEqual([]);
  });

  it('the test card says the camera works and records nothing', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    await user.keyboard(`${TEST_CARD}{Enter}`);
    expect(await screen.findByText(atx.testCardOk)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('leaving before the shift ends asks why; the answer goes with the scan’s id', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    answer = (c) =>
      c.method === 'POST'
        ? {
            status: 200,
            body: {
              ok: true,
              name: 'Asha',
              photoUrl: null,
              punch: 'OUT',
              at: NOW,
              late: false,
              lateMinutes: 0,
              earlyExit: true,
              date: '2026-12-19',
              scanId: (c.body as { scanId?: string }).scanId ?? null,
            },
          }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: state() };
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    await user.keyboard(`${CARD}{Enter}`);
    expect(await screen.findByRole('heading', { level: 2, name: atx.earlyTitle('Asha') })).toBeInTheDocument();
    const scanId = (calls.at(-1)!.body as { scanId: string }).scanId;
    await user.click(screen.getByRole('button', { name: atx.earlyReasons.UNWELL }));
    await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: '/api/kiosk?part=reason', method: 'POST', body: { scanId, reason: 'UNWELL' } }));
  });

  it('a fresh start sends kept scans only once StoryMaze has answered, with the position it asks for, and keeps them until taken', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const kept = await newScan(KEY, CARD, NOW - 20 * 60_000);
    localStorage.setItem(KIOSK_QUEUE_STORE, JSON.stringify([kept]));
    const getCurrentPosition = vi.fn((ok: PositionCallback) => ok({ coords: { latitude: 12.97, longitude: 77.59, accuracy: 30 } } as GeolocationPosition));
    vi.stubGlobal('navigator', { ...navigator, geolocation: { getCurrentPosition } });
    answer = (c) =>
      c.method === 'POST'
        ? (c.body as { position?: unknown }).position
          ? { status: 200, body: { ok: true, name: 'Asha', photoUrl: null, punch: 'IN', at: kept.at, late: false, lateMinutes: 0, date: '2026-12-19' } }
          : { status: 409, body: { ok: false, reason: 'LOCATION_NEEDED', error: 'Allow location.' } }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: { ...state(), needsPosition: true } };
    show();
    await waitFor(() => expect(localStorage.getItem(KIOSK_QUEUE_STORE)).toBeNull());
    const posts = calls.filter((c) => c.method === 'POST');
    // Not before StoryMaze said what it needs.
    expect(calls.findIndex((c) => c.method === 'GET' && !c.url.includes('roster'))).toBeLessThan(calls.indexOf(posts[0]));
    expect(posts.every((c) => (c.body as { position?: unknown }).position)).toBe(true);
    expect(posts.at(-1)).toMatchObject({ body: { scanId: kept.scanId, queued: true, position: { lat: 12.97, lng: 77.59, accuracy: 30 } } });
  });

  it('a kept scan StoryMaze can’t take yet for the kiosk’s place stays kept', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const kept = await newScan(KEY, CARD, NOW - 20 * 60_000);
    localStorage.setItem(KIOSK_QUEUE_STORE, JSON.stringify([kept]));
    answer = (c) =>
      c.method === 'POST'
        ? { status: 409, body: { ok: false, reason: 'KIOSK_AWAY', error: 'This kiosk isn’t at its branch.' } }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: state() };
    show();
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    await waitFor(() => expect(screen.getByText(atx.waitingScans(1))).toBeInTheDocument());
    expect(queuedScans()).toEqual([kept]);
  });

  it('a kept scan refused for good is dropped and the kiosk says it was not recorded; one waiting for its own reason holds only that person’s scans', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const other = 'STORIES-STAFF:ZZZZZZZZZZZZ';
    const third = 'STORIES-STAFF:YYYYYYYYYYYY';
    const old = await newScan(KEY, third, NOW - 30 * 60_000);
    const first = await newScan(KEY, CARD, NOW - 25 * 60_000);
    const second = await newScan(KEY, CARD, NOW - 20 * 60_000);
    const theirs = await newScan(KEY, other, NOW - 15 * 60_000);
    localStorage.setItem(KIOSK_QUEUE_STORE, JSON.stringify([old, first, second, theirs]));
    answer = (c) => {
      if (c.method !== 'POST') return c.url.includes('roster') ? { status: 200, body: roster } : { status: 200, body: state() };
      const card = (c.body as { card: string }).card;
      if (card === third) return { status: 409, body: { ok: false, reason: 'SCAN_TOO_OLD', error: 'Not recorded.' } };
      if (card === CARD) return { status: 503, body: { ok: false, reason: 'INTERNAL', error: 'Something went wrong.' } };
      return { status: 200, body: { ok: true, name: 'Ravi', photoUrl: null, punch: 'IN', at: NOW, late: false, lateMinutes: 0, date: '2026-12-19' } };
    };
    show();
    expect(await screen.findByText(atx.scansNotRecorded(1))).toBeInTheDocument();
    await waitFor(() => expect(queuedScans().map((q) => q.scanId)).toEqual([first.scanId, second.scanId]));
    const sent = calls.filter((c) => c.method === 'POST').map((c) => (c.body as { scanId: string }).scanId);
    // The person's later scan never went ahead of their earlier one; the others went on.
    expect(sent).toEqual([old.scanId, first.scanId, theirs.scanId]);
  });

  it('a card whose earlier scan still waits goes behind it, answered from the names', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    const kept = await newScan(KEY, CARD, NOW - 20 * 60_000);
    localStorage.setItem(KIOSK_QUEUE_STORE, JSON.stringify([kept]));
    answer = (c) =>
      c.method === 'POST'
        ? { status: 503, body: { ok: false, reason: 'INTERNAL', error: 'Something went wrong.' } }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: state() };
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    await user.keyboard(`${CARD}{Enter}`);
    expect(await screen.findByText(atx.savedBehind)).toBeInTheDocument();
    expect(queuedScans()).toHaveLength(2);
    // Never sent on its own, ahead of the earlier one.
    expect(calls.filter((c) => c.method === 'POST').every((c) => (c.body as { scanId: string }).scanId === kept.scanId)).toBe(true);
  });

  it('a live scan refused for a module switched off says so; it is not kept as if offline', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    answer = (c) =>
      c.method === 'POST'
        ? { status: 409, body: { ok: false, reason: 'MODULE_OFF', error: 'Attendance is switched off for this branch.' } }
        : c.url.includes('roster')
          ? { status: 200, body: roster }
          : { status: 200, body: state() };
    const user = userEvent.setup();
    show();
    await screen.findByRole('button', { name: 'Asha' });
    await user.keyboard(`${CARD}{Enter}`);
    expect(await screen.findByText('Attendance is switched off for this branch.')).toHaveAttribute('role', 'alert');
    expect(queuedScans()).toEqual([]);
  });

  it('starts without internet from the names and the page it kept, and answers a card from them', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    localStorage.setItem(KIOSK_STATE_STORE, JSON.stringify({ state: state(), offset: 0 }));
    localStorage.setItem(KIOSK_ROSTER_STORE, JSON.stringify({ day: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), people: roster.people }));
    offline = true;
    const user = userEvent.setup();
    show();
    expect(screen.getByRole('button', { name: 'Asha' })).toBeInTheDocument();
    expect(screen.getByText('Central · Front door')).toBeInTheDocument();
    await user.keyboard(`${CARD}{Enter}`);
    expect(await screen.findByText(/^Good (morning|afternoon|evening), Asha! Checked in at/)).toBeInTheDocument();
    expect(queuedScans()).toHaveLength(1);
    // It tried the scan live once; nothing kept is sent before StoryMaze answers.
    expect(calls.filter((c) => c.method === 'POST').map((c) => (c.body as { queued?: boolean }).queued)).toEqual([undefined]);
  });

  it('a pairing whose answer was lost is asked again with the same secret when the internet is back', async () => {
    window.history.replaceState(null, '', `/kiosk#pair=org1.kiosk1.${'f'.repeat(64)}`);
    offline = true;
    answer = (c) =>
      c.url.includes('part=pair') ? { status: 200, body: { ok: true, orgId: 'org1', kioskId: 'kiosk1' } } : c.url.includes('roster') ? { status: 200, body: roster } : { status: 200, body: state() };
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent(atx.pairWillRetry);
    const pending = JSON.parse(localStorage.getItem(KIOSK_PAIRING_STORE)!) as { secret: string };
    expect(pending.secret).toBe((calls[0].body as { secret: string }).secret);
    offline = false;
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(await screen.findByRole('button', { name: 'Asha' })).toBeInTheDocument();
    const pairs = calls.filter((c) => c.url.includes('part=pair'));
    expect(pairs).toHaveLength(2);
    expect((pairs[1].body as { secret: string }).secret).toBe(pending.secret);
    expect(localStorage.getItem(KIOSK_KEY_STORE)).toBe(`org1.kiosk1.${pending.secret}`);
    expect(localStorage.getItem(KIOSK_PAIRING_STORE)).toBeNull();
  });

  it('sleeps outside the branch’s hours, and a tap wakes it', async () => {
    localStorage.setItem(KIOSK_KEY_STORE, KEY);
    answer = (c) => (c.url.includes('roster') ? { status: 200, body: roster } : { status: 200, body: state(true) });
    const user = userEvent.setup();
    show();
    const sleeping = await screen.findByRole('button', { name: new RegExp(atx.tapToWake) });
    await user.click(sleeping);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Asha' })).toBeInTheDocument());
  });
});

describe('staff cards and the register', () => {
  it("a staff card's QR carries its kiosk code once it has one, else the employee ID", () => {
    // 2026-12-22: printed with the StoryMaze prefix from now on (cards printed before keep working, above).
    expect(staffCardQr({ code: 'EMP-0001', cardCode: 'ABCDEFGHJKLM' })).toBe('STORYMAZE-STAFF:ABCDEFGHJKLM');
    expect(staffCardQr({ code: 'EMP-0001' })).toBe('EMP-0001');
  });

  it('the register exports one row per person, a column per day with its letter and marks, then the totals', () => {
    const r: Register = {
      month: '2026-12',
      branchId: 'b1',
      today: '2026-12-19',
      finalized: false,
      days: [
        { date: '2026-12-01', weekday: 'TUE', holiday: null, branchDay: null },
        { date: '2026-12-02', weekday: 'WED', holiday: 'Founders day', branchDay: null },
      ],
      people: [
        {
          employeeId: 'e1',
          name: 'Asha Kumar',
          code: 'EMP-1',
          designation: null,
          movedAway: false,
          cells: [{ c: 'P', late: true, edited: true }, { c: 'HO' }],
          totals: { present: 1, halfDays: 0, absent: 0, leaveDays: 0, weeklyOffs: 0, holidays: 1, lateDays: 1, latePenaltyDays: 0, missedCheckouts: 0, payableDays: 2 },
          look: { mondaysFridays: 0, nextToBreaks: 0, flagged: false },
          fieldDays: 0,
          exceptions: 0,
          summary: null,
        },
      ],
    };
    const sheet = registerSheet(r, 'Central');
    expect(sheet.rows[0].slice(0, 5)).toEqual([expect.any(String), expect.any(String), expect.any(String), '01', '02']);
    expect(sheet.rows[1].slice(0, 5)).toEqual(['EMP-1', 'Asha Kumar', 'Central', 'P•*', 'HO']);
    // 2026-12-19: the late-penalty days column follows the late days (docs/DECISIONS.md D62).
    expect(sheet.rows[1].slice(5)).toEqual([1, 0, 0, 0, 0, 1, 1, 0, 0, 2]);
  });
});
