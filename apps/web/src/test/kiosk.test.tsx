import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerSheet } from '../admin/people/AttendanceRegister';
import type { Register } from '../data/attendance';
import { KIOSK_KEY_STORE, staffCardQr } from '../data/kiosk';
import { KioskPage } from '../kiosk/KioskPage';
import { atx } from '../strings/attendance';

// The check-in kiosk page (docs/HRMS.md §8) with /api/kiosk faked: no one is signed in, only the kiosk's key.

const KEY = `org1.kiosk1.${'A'.repeat(43)}`;
const NOW = Date.parse('2026-12-19T09:12:00+05:30');

type Call = { url: string; method: string; key: string | null; body: unknown };
let calls: Call[];
let answer: (c: Call) => { status: number; body: unknown };

const state = (asleep = false) => ({
  ok: true,
  kiosk: { name: 'Front door', branchName: 'Central' },
  org: { name: 'StoryMaze Corporate', shortName: 'StoryMaze', color: '#1f6f8b', logoUrl: null },
  now: NOW,
  sleep: { mode: 'HOURS', asleep, until: asleep ? NOW + 3_600_000 : null, wakeMinutes: 10 },
});
const roster = {
  ok: true,
  people: [
    { id: 'e1', name: 'Asha', photoUrl: null },
    { id: 'e2', name: 'Ravi', photoUrl: null },
  ],
};

beforeEach(() => {
  calls = [];
  answer = (c) =>
    c.method === 'POST'
      ? { status: 200, body: { ok: true, name: 'Asha', photoUrl: null, punch: 'IN', at: NOW, late: true, lateMinutes: 12, date: '2026-12-19' } }
      : c.url.includes('roster')
        ? { status: 200, body: roster }
        : { status: 200, body: state() };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? 'GET', key: (init.headers as Record<string, string> | undefined)?.['X-Kiosk-Key'] ?? null, body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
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
    expect(screen.getByRole('heading', { level: 1, name: atx.enterPin('Asha') })).toBeInTheDocument();
    const ok = screen.getByRole('button', { name: atx.okPin });
    for (const d of ['2', '5', '8']) await user.click(screen.getByRole('button', { name: atx.digit(d) }));
    expect(ok).toBeDisabled();
    await user.click(screen.getByRole('button', { name: atx.digit('0') }));
    await user.click(ok);
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { employeeId: 'e1', pin: '2580' } });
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
    expect(await screen.findByRole('alert')).toHaveTextContent("That PIN isn't right. 4 tries left.");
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
    expect(await screen.findByRole('alert')).toHaveTextContent('This device is about 8 km from Central.');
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
    expect(staffCardQr({ code: 'EMP-0001', cardCode: 'ABCDEFGHJKLM' })).toBe('STORIES-STAFF:ABCDEFGHJKLM');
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
