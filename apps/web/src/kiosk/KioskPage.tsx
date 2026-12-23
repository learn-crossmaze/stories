// The check-in kiosk (app.storymaze.in/kiosk; docs/HRMS.md §8, "Check-in kiosk"; D140): a tablet at the branch door
// where staff check in and out by holding their staff card up to its camera, which is always on, or by choosing their
// name and entering their PIN. No one is signed in: the tablet pairs once with a one-time link from Organisation →
// Devices and keeps the kiosk's key, and talks to /api/kiosk. Each card scan is signed with the key's secret when it
// is made; without internet the kiosk answers at once from its list of names, keeps the scan and sends it later, and
// StoryMaze records it at the time it was made, once. It keeps its list of names on the tablet and the service worker
// keeps the page (src/sw.js), so it also starts without internet. It shows the time and a friendly answer, never
// anyone's details beyond first names and photos, sleeps outside the branch's hours (a tap wakes it a while), and can
// be installed as a full-screen app.
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CameraScanner } from '../admin/components/CameraScanner';
import { useFullSize } from '../shared/appearance';
import { isBrandColor } from '../shared/brandColor';
import {
  cardKey,
  cardPrefixOf,
  cardWaiting,
  EARLY_REASONS,
  type EarlyReason,
  flushQueue,
  giveEarlyReason,
  keep,
  kept,
  KIOSK_KEY_STORE,
  KIOSK_PAIRING_STORE,
  KIOSK_QUEUE_STORE,
  KIOSK_ROSTER_STORE,
  KIOSK_STATE_STORE,
  KioskError,
  type KioskPerson,
  kioskPinPunch,
  type KioskPunched,
  kioskRoster,
  kioskState,
  type KioskState,
  keyParts,
  newScan,
  pairFrom,
  pairThisDevice,
  pendingPairing,
  queuedScans,
  queueScan,
  sendLater,
  sendScan,
  type SignedScan,
  TEST_CARD,
} from '../data/kiosk';
import { atx } from '../strings/attendance';

/** How often the page asks what to show (the time, sleep), reads the names again, and tries to send kept scans. */
const STATE_MS = 5 * 60_000;
const ROSTER_MS = 30 * 60_000;
const FLUSH_MS = 60_000;
/** The PIN screen and the answer go back to the names by themselves after this long. */
const PIN_IDLE_MS = 30_000;
const DONE_MS = 5_000;
/** The early-leave question waits this long for an answer. */
const REASON_MS = 60_000;
/** The same card held up again within this long is the same scan (people hold it there a moment). */
const SAME_CARD_MS = 5_000;
const MAX_PIN = 6;
/** A scan photo is a small JPEG (the server takes up to 120 000 bytes). */
const PHOTO_WIDTH = 320;
const PHOTO_MAX_BYTES = 110_000;

const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const longDate = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' });
const hourIST = (ms: number) => new Date(ms + 330 * 60_000).getUTCHours();
const dayIST = (ms: number) => new Date(ms + 330 * 60_000).toISOString().slice(0, 10);

const storedKey = () => {
  try {
    return localStorage.getItem(KIOSK_KEY_STORE);
  } catch {
    return null;
  }
};

/** A small JPEG of what the camera sees now (base64), for a branch that asks for a photo with each scan. */
function snapshot(video: HTMLVideoElement | null): string | null {
  if (!video?.videoWidth) return null;
  const canvas = document.createElement('canvas');
  canvas.width = PHOTO_WIDTH;
  canvas.height = Math.round((video.videoHeight * PHOTO_WIDTH) / video.videoWidth);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.7, 0.5, 0.35]) {
    const url = canvas.toDataURL('image/jpeg', quality);
    const base64 = url.slice(url.indexOf(',') + 1);
    if ((base64.length * 3) / 4 <= PHOTO_MAX_BYTES) return base64;
  }
  return null;
}

function Face({ person, large }: { person: { name: string; photoUrl: string | null }; large?: boolean }) {
  return person.photoUrl ? (
    <img className={`kiosk-face${large ? ' kiosk-face-lg' : ''}`} src={person.photoUrl} alt={atx.photoOf(person.name)} />
  ) : (
    <span className={`kiosk-face${large ? ' kiosk-face-lg' : ''}`} aria-hidden="true">
      {person.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/** What the kiosk keeps of its last answers from StoryMaze, to start without internet. */
interface KeptState {
  state: KioskState;
  offset: number;
}
interface KeptRoster {
  day: string;
  people: KioskPerson[];
}

/** The list of names kept on the tablet; from another day, nobody is taken as checked in. */
function keptPeople(): KioskPerson[] {
  const roster = kept<KeptRoster>(KIOSK_ROSTER_STORE);
  if (!roster || !Array.isArray(roster.people)) return [];
  return roster.day === dayIST(Date.now()) ? roster.people : roster.people.map((p) => ({ ...p, in: false }));
}

/**
 * A new release took over this page (or the service worker first did): the page loads again while online, so the
 * service worker keeps this release's page and files and the kiosk starts without internet (src/sw.js).
 */
function useOfflineStart() {
  useEffect(() => {
    const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
    if (!sw) return;
    const again = () => {
      if (navigator.onLine) window.location.reload();
    };
    sw.addEventListener('controllerchange', again);
    return () => sw.removeEventListener('controllerchange', again);
  }, []);
}

/** Uses the kiosk's own manifest (start at /kiosk, full screen) so the browser installs it as the kiosk. */
function useKioskManifest() {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    const before = link?.getAttribute('href') ?? null;
    link?.setAttribute('href', '/kiosk.webmanifest');
    return () => {
      if (link && before) link.setAttribute('href', before);
    };
  }, []);
}

/** Keeps the screen on while the kiosk is awake, where the browser allows it. */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on || !('wakeLock' in navigator)) return;
    let lock: { release: () => Promise<void> } | null = null;
    let done = false;
    const ask = () =>
      (navigator as Navigator & { wakeLock: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } }).wakeLock
        .request('screen')
        .then((l) => (done ? void l.release() : (lock = l)))
        .catch(() => undefined);
    void ask();
    const again = () => document.visibilityState === 'visible' && void ask();
    document.addEventListener('visibilitychange', again);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', again);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

/**
 * A tablet that isn't a kiosk yet: it pairs with the link opened on it (`#pair=…`, read once and taken out of the
 * address) or the pairing QR code scanned here.
 */
function NotSetUp({ off, onPaired }: { off: boolean; onPaired: (key: string) => void }) {
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pair = useCallback(
    async (text: string) => {
      const code = pairFrom(text);
      if (!code) return setProblem(atx.notPairCode);
      setBusy(true);
      setProblem(null);
      try {
        onPaired(await pairThisDevice(code, atx.pairNoPosition));
      } catch (e) {
        setProblem(e instanceof KioskError ? (pendingPairing() ? atx.pairWillRetry : e.message || atx.pairFailed) : atx.pairFailed);
      } finally {
        setBusy(false);
      }
    },
    [onPaired],
  );
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.startsWith('#pair=')) {
      // Out of the address at once: the link works once, and a reload must not try it again (a pairing whose answer
      // was lost is kept on the tablet with its secret instead, and asked again: pendingPairing).
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      void pair(hash);
    } else {
      const pending = pendingPairing();
      if (pending) void pair(pending.pair);
    }
    const online = () => {
      const pending = pendingPairing();
      if (pending) void pair(pending.pair);
    };
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [pair]);
  return (
    <main className="kiosk">
      <div className="kiosk-main kiosk-done">
        <h1>{busy ? atx.pairing : atx.kioskNotSetUpTitle}</h1>
        {off && !busy && <p className="kiosk-error">{atx.kioskWasOff}</p>}
        {problem && (
          <p className="kiosk-error" role="alert">
            {problem}
          </p>
        )}
        {!busy && problem && pendingPairing() && (
          <button type="button" className="btn btn-filled" onClick={() => void pair(pendingPairing()?.pair ?? '')}>
            {atx.pairTryAgain}
          </button>
        )}
        {!busy && <p>{atx.kioskNotSetUp}</p>}
        {!busy &&
          (scanning ? (
            <div className="kiosk-scan">
              <CameraScanner
                continuous={false}
                hint={atx.scanPairHint}
                showRead={false}
                onClose={() => setScanning(false)}
                onDetect={(text) => {
                  setScanning(false);
                  void pair(text);
                }}
              />
            </div>
          ) : (
            <button type="button" className="btn btn-filled" onClick={() => setScanning(true)}>
              {atx.scanPairCode}
            </button>
          ))}
      </div>
    </main>
  );
}

type Screen =
  | { kind: 'names' }
  | { kind: 'pin'; person: KioskPerson }
  | { kind: 'done'; result: KioskPunched; kept?: 'offline' | 'behind' }
  | { kind: 'kept'; how: 'offline' | 'behind' }
  | { kind: 'reason'; result: KioskPunched }
  | { kind: 'test' };

function PinPad({ person, busy, error, onSubmit, onBack }: { person: KioskPerson; busy: boolean; error: string | null; onSubmit: (pin: string) => void; onBack: () => void }) {
  const [pin, setPin] = useState('');
  useEffect(() => {
    if (error) setPin('');
  }, [error]);
  useEffect(() => {
    const t = window.setTimeout(onBack, PIN_IDLE_MS);
    return () => window.clearTimeout(t);
  }, [pin, onBack]);
  const press = (d: string) => setPin((p) => (p.length < MAX_PIN ? p + d : p));
  return (
    <section className="kiosk-pin" aria-labelledby="kiosk-pin-title">
      <Face person={person} large />
      <h2 id="kiosk-pin-title">{atx.enterPin(person.name)}</h2>
      <div className="kiosk-dots" role="status" aria-label={atx.pinDigits(pin.length)}>
        {Array.from({ length: MAX_PIN }, (_, i) => (
          <span key={i} className={i < pin.length ? 'on' : undefined} />
        ))}
      </div>
      {error && (
        <p className="kiosk-error" role="alert">
          {error}
        </p>
      )}
      <div className="kiosk-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className="kiosk-key" aria-label={atx.digit(d)} disabled={busy} onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button type="button" className="kiosk-key" aria-label={atx.deleteDigit} disabled={busy || !pin} onClick={() => setPin((p) => p.slice(0, -1))}>
          ⌫
        </button>
        <button type="button" className="kiosk-key" aria-label={atx.digit('0')} disabled={busy} onClick={() => press('0')}>
          0
        </button>
        <button type="button" className="kiosk-key kiosk-key-ok" disabled={busy || pin.length < 4} onClick={() => onSubmit(pin)}>
          {atx.okPin}
        </button>
      </div>
      <button type="button" className="btn btn-text" onClick={onBack}>
        {atx.back}
      </button>
      <p className="kiosk-note">{atx.noPinHelp}</p>
    </section>
  );
}

/** A message that goes back to the names by itself (or with a tap). */
function Answer({ onDone, children }: { onDone: () => void; children: ReactNode }) {
  useEffect(() => {
    const t = window.setTimeout(onDone, DONE_MS);
    return () => window.clearTimeout(t);
  }, [onDone]);
  return (
    <button type="button" className="kiosk-done kiosk-done-button" onClick={onDone}>
      {children}
    </button>
  );
}

function Done({ result, kept, onDone }: { result: KioskPunched; kept?: 'offline' | 'behind'; onDone: () => void }) {
  const time = clock.format(new Date(result.at));
  return (
    <Answer onDone={onDone}>
      <Face person={result} large />
      <strong role="status">{result.punch === 'IN' ? atx.checkedIn(atx.greeting(hourIST(result.at)), result.name, time) : atx.checkedOut(result.name, time)}</strong>
      {result.punch === 'IN' && result.late && <span>{atx.lateNote(result.lateMinutes)}</span>}
      {kept && <span className="kiosk-note">{kept === 'behind' ? atx.savedBehind : atx.savedOffline}</span>}
    </Answer>
  );
}

/** Why someone leaves before their shift ends: asked for a minute; "Not now" (or no answer) leaves it unsaid. */
function EarlyReasonAsk({ result, onPick, onDone }: { result: KioskPunched; onPick: (reason: EarlyReason) => void; onDone: () => void }) {
  useEffect(() => {
    const t = window.setTimeout(onDone, REASON_MS);
    return () => window.clearTimeout(t);
  }, [onDone]);
  return (
    <section className="kiosk-pin" aria-labelledby="kiosk-reason-title">
      <Face person={result} large />
      <p role="status">{atx.checkedOut(result.name, clock.format(new Date(result.at)))}</p>
      <h2 id="kiosk-reason-title">{atx.earlyTitle(result.name)}</h2>
      <div className="kiosk-reasons">
        {EARLY_REASONS.map((r) => (
          <button key={r} type="button" className="kiosk-person" onClick={() => onPick(r)}>
            {atx.earlyReasons[r]}
          </button>
        ))}
      </div>
      <button type="button" className="btn btn-text" onClick={onDone}>
        {atx.notNow}
      </button>
    </section>
  );
}

/** Words for a refusal: the server's own, or the kiosk's for a lost connection. */
const problemText = (e: unknown) => (e instanceof KioskError ? (e.reason === 'NETWORK' ? atx.noConnection : e.message || atx.kioskTrouble) : atx.kioskTrouble);

export function KioskPage() {
  useKioskManifest();
  // A tablet touched from arm's length: never the console's smaller size on this screen.
  useFullSize();
  useOfflineStart();
  const [key, setKey] = useState(storedKey);
  const [switchedOff, setSwitchedOff] = useState(false);
  // What StoryMaze last said, kept on the tablet: the kiosk starts with it, offline too.
  const [state, setState] = useState<KioskState | null>(() => (storedKey() ? (kept<KeptState>(KIOSK_STATE_STORE)?.state ?? null) : null));
  const [offset, setOffset] = useState(() => kept<KeptState>(KIOSK_STATE_STORE)?.offset ?? 0);
  const [people, setPeople] = useState<KioskPerson[]>(() => (storedKey() ? keptPeople() : []));
  /** StoryMaze has answered since the page opened: kept scans go only then, with what it says now (its position). */
  const [heard, setHeard] = useState(false);
  const fresh = useRef<KioskState | null>(null);
  const [notRecorded, setNotRecorded] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [screen, setScreen] = useState<Screen>({ kind: 'names' });
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [wokenUntil, setWokenUntil] = useState(0);
  const [waiting, setWaiting] = useState(() => queuedScans().length);
  const typed = useRef('');
  const video = useRef<HTMLVideoElement | null>(null);
  const lastCard = useRef<{ text: string; at: number } | null>(null);
  const flushing = useRef(false);

  const forget = useCallback(() => {
    try {
      localStorage.removeItem(KIOSK_KEY_STORE);
      // Scans signed with a key that no longer works can't be sent; the names and what it showed go with it.
      for (const store of [KIOSK_QUEUE_STORE, KIOSK_ROSTER_STORE, KIOSK_STATE_STORE, KIOSK_PAIRING_STORE]) localStorage.removeItem(store);
    } catch {
      /* nothing kept */
    }
    setSwitchedOff(true);
    setWaiting(0);
    setState(null);
    setPeople([]);
    setHeard(false);
    fresh.current = null;
    setKey(null);
  }, []);
  const failed = useCallback(
    (e: unknown) => {
      if (e instanceof KioskError && e.reason === 'KIOSK_OFF') forget();
      else setProblem(problemText(e));
    },
    [forget],
  );

  const loadState = useCallback(async () => {
    if (!key) return;
    try {
      const s = await kioskState(key);
      const off = s.now - Date.now();
      fresh.current = s;
      setState(s);
      setOffset(off);
      keep(KIOSK_STATE_STORE, { state: s, offset: off } satisfies KeptState);
      setHeard(true);
      setProblem(null);
    } catch (e) {
      // Offline, the kiosk carries on with what it has (it answers card scans from its list of names).
      if (!(e instanceof KioskError) || e.reason !== 'NETWORK') failed(e);
    }
  }, [key, failed]);
  const loadRoster = useCallback(async () => {
    if (!key) return;
    try {
      const list = await kioskRoster(key);
      setPeople(list);
    } catch (e) {
      if (!(e instanceof KioskError) || e.reason !== 'NETWORK') failed(e);
    }
  }, [key, failed]);

  /**
   * Sends the scans kept while offline (one at a time, oldest first), once StoryMaze has answered since the page
   * opened: what it says now decides (whether a position goes with each), never what was kept from before.
   */
  const flush = useCallback(async () => {
    const now = fresh.current;
    if (!key || !now || flushing.current || !queuedScans().length) return;
    flushing.current = true;
    try {
      setWaiting(await flushQueue(key, !!now.needsPosition, () => setNotRecorded((n) => n + 1)));
    } catch (e) {
      failed(e);
    } finally {
      flushing.current = false;
    }
  }, [key, failed]);

  // The names as they are now, kept for a start without internet (with who is in, as answers change it).
  useEffect(() => {
    if (key && people.length) keep(KIOSK_ROSTER_STORE, { day: dayIST(Date.now()), people } satisfies KeptRoster);
  }, [key, people]);

  useEffect(() => {
    if (heard) void flush();
  }, [heard, flush]);

  useEffect(() => {
    void loadState();
    void loadRoster();
    const s = window.setInterval(() => void loadState(), STATE_MS);
    const r = window.setInterval(() => void loadRoster(), ROSTER_MS);
    const f = window.setInterval(() => void flush(), FLUSH_MS);
    // Back online: StoryMaze is asked what to show first, then the kept scans go.
    const online = () => void loadState().then(() => flush());
    window.addEventListener('online', online);
    return () => {
      window.clearInterval(s);
      window.clearInterval(r);
      window.clearInterval(f);
      window.removeEventListener('online', online);
    };
  }, [loadState, loadRoster, flush]);

  // The clock ticks every second; a new day reads the names again (field days change them).
  const today = dayIST(now + offset);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  useEffect(() => {
    void loadRoster();
  }, [today, loadRoster]);

  const serverNow = now + offset;
  const asleep = !!state?.sleep.asleep && serverNow > wokenUntil && (state.sleep.until === null || serverNow < state.sleep.until);
  useWakeLock(!asleep);
  // Its sleep ends by itself: the page asks again when it is due to wake.
  useEffect(() => {
    if (!state?.sleep.until) return;
    const wait = state.sleep.until - serverNow;
    if (wait <= 0 || wait > STATE_MS) return;
    const t = window.setTimeout(() => void loadState(), wait + 1000);
    return () => window.clearTimeout(t);
  }, [state?.sleep.until, serverNow, loadState]);

  /** Shows StoryMaze's answer, and notes the person as in or out for the next answer given offline. */
  const answered = useCallback((result: KioskPunched, personId: string | null) => {
    if (personId) setPeople((list) => list.map((p) => (p.id === personId ? { ...p, in: result.punch === 'IN' } : p)));
    setFind('');
    setScreen(result.punch === 'OUT' && result.earlyExit && result.scanId && !result.replayed ? { kind: 'reason', result } : { kind: 'done', result });
  }, []);

  const pinPunch = useCallback(
    async (person: KioskPerson, pin: string) => {
      if (!key) return;
      setBusy(true);
      setProblem(null);
      try {
        answered(await kioskPinPunch(key, person.id, pin, !!(fresh.current ?? state)?.needsPosition), person.id);
      } catch (e) {
        if (e instanceof KioskError && e.reason === 'NETWORK') setProblem(atx.pinNeedsInternet);
        else failed(e);
      } finally {
        setBusy(false);
      }
    },
    [key, state, answered, failed],
  );

  /** A scan kept to send later, answered at once from the list of names (`how`: no internet, or behind an earlier scan). */
  const keptAnswer = useCallback(
    (scan: SignedScan, person: KioskPerson | null, how: 'offline' | 'behind') => {
      queueScan(scan);
      setWaiting(queuedScans().length);
      setFind('');
      if (person) {
        const at = scan.at + offset;
        const result: KioskPunched = { name: person.name, photoUrl: person.photoUrl, punch: person.in ? 'OUT' : 'IN', at, late: false, lateMinutes: 0, date: dayIST(at) };
        setPeople((list) => list.map((p) => (p.id === person.id ? { ...p, in: !p.in } : p)));
        setScreen({ kind: 'done', result, kept: how });
      } else setScreen({ kind: 'kept', how });
    },
    [offset],
  );

  /**
   * A card held up to the camera (or typed by a USB scanner): signed now, sent now; without internet (or with StoryMaze
   * busy), answered from the list of names and kept to send later. A card whose earlier scan still waits goes behind
   * it, so the person's scans reach StoryMaze in order. The test card only says the camera works.
   */
  const cardScan = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      const at = Date.now();
      if (lastCard.current?.text === text && at - lastCard.current.at < SAME_CARD_MS) return;
      lastCard.current = { text, at };
      if (text === TEST_CARD) {
        setProblem(null);
        setScreen({ kind: 'test' });
        return;
      }
      if (!key) return;
      if (!cardPrefixOf(text)) {
        setProblem(atx.notStaffCard);
        return;
      }
      const kioskId = keyParts(key)?.kioskId ?? '';
      const [hash, scan] = await Promise.all([cardKey(kioskId, text), newScan(key, text, at)]);
      const person = people.find((p) => p.card && p.card === hash) ?? null;
      const photo = state?.photos ? snapshot(video.current) : null;
      if (photo) scan.photo = photo;
      setProblem(null);
      if (cardWaiting(text)) {
        keptAnswer(scan, person, 'behind');
        void flush();
        return;
      }
      setBusy(true);
      try {
        answered(await sendScan(key, scan, !!(fresh.current ?? state)?.needsPosition), person?.id ?? null);
      } catch (e) {
        // No internet (or StoryMaze busy): kept, signed, to be sent later at its own time. Any other refusal is shown.
        if (sendLater(e)) keptAnswer(scan, person, 'offline');
        else if (e instanceof KioskError && e.reason === 'CARD_UNKNOWN') setProblem(atx.cardNotHere);
        else failed(e);
      } finally {
        setBusy(false);
      }
    },
    [key, people, state, keptAnswer, flush, answered, failed],
  );

  // A USB or Bluetooth scanner types the card's code and Enter, wherever the focus is (not in the name search).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
      if (e.key === 'Enter') {
        const text = typed.current;
        typed.current = '';
        if (cardPrefixOf(text) || text === TEST_CARD) void cardScan(text);
      } else if (e.key.length === 1) typed.current = (typed.current + e.key).slice(-60);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cardScan]);

  const backToNames = useCallback(() => {
    setScreen({ kind: 'names' });
    setProblem(null);
  }, []);
  const giveReason = useCallback(
    (result: KioskPunched, reason: EarlyReason) => {
      if (key && result.scanId) void giveEarlyReason(key, result.scanId, reason).catch(() => undefined);
      backToNames();
    },
    [key, backToNames],
  );
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return q ? people.filter((p) => p.name.toLowerCase().includes(q)) : people;
  }, [people, find]);

  if (!key)
    return (
      <NotSetUp
        off={switchedOff}
        onPaired={(k) => {
          setSwitchedOff(false);
          setKey(k);
        }}
      />
    );
  // The organization’s colour (Master Control → Branding), else StoryMaze’s own.
  const color = isBrandColor(state?.org.color) ? state.org.color : '#b4502b';
  const time = clock.format(new Date(serverNow));

  if (asleep) {
    return (
      <button type="button" className="kiosk-sleep" onClick={() => setWokenUntil(serverNow + (state?.sleep.wakeMinutes ?? 10) * 60_000)}>
        <strong>{time}</strong>
        <span>{state?.sleep.until ? atx.asleepUntil(clock.format(new Date(state.sleep.until))) : atx.asleep}</span>
        <span>{atx.tapToWake}</span>
      </button>
    );
  }

  return (
    <main className="kiosk">
      <header className="kiosk-head" style={{ background: color }}>
        {state?.org.logoUrl && <img src={state.org.logoUrl} alt="" />}
        <div className="kiosk-place">
          <strong>{state?.org.shortName || state?.org.name || ''}</strong>
          <span>{state ? `${state.kiosk.branchName} · ${state.kiosk.name}` : ''}</span>
        </div>
        {waiting > 0 && (
          <span className="kiosk-waiting" role="status">
            {atx.waitingScans(waiting)}
          </span>
        )}
        {notRecorded > 0 && (
          <span className="kiosk-waiting" role="status">
            {atx.scansNotRecorded(notRecorded)}
          </span>
        )}
        <div className="kiosk-clock" aria-live="off">
          <strong>{time}</strong>
          <span>{longDate.format(new Date(serverNow))}</span>
        </div>
        {document.fullscreenEnabled && !document.fullscreenElement && (
          <button type="button" className="btn btn-text" onClick={() => void document.documentElement.requestFullscreen().catch(() => undefined)}>
            {atx.fullScreen}
          </button>
        )}
      </header>
      <div className="kiosk-body">
        {/* The camera stays on while the kiosk is awake: a card is read whatever the other side shows. */}
        <section className="kiosk-camera kiosk-scan" aria-labelledby="kiosk-scan-title">
          <h1 id="kiosk-scan-title">{atx.scanCard}</h1>
          <CameraScanner continuous hint={atx.scanHint} showRead={false} videoRef={video} onDetect={(text) => void cardScan(text)} />
          {state?.photos && <p className="kiosk-note">{atx.photoNote}</p>}
          <p className="kiosk-note">{atx.orTapName}</p>
        </section>
        <div className="kiosk-main">
          {screen.kind === 'done' ? (
            <Done result={screen.result} kept={screen.kept} onDone={backToNames} />
          ) : screen.kind === 'kept' ? (
            <Answer onDone={backToNames}>
              <strong role="status">{screen.how === 'behind' ? atx.savedBehind : atx.savedOffline}</strong>
            </Answer>
          ) : screen.kind === 'test' ? (
            <Answer onDone={backToNames}>
              <strong role="status">{atx.testCardOk}</strong>
            </Answer>
          ) : screen.kind === 'reason' ? (
            <EarlyReasonAsk result={screen.result} onPick={(r) => giveReason(screen.result, r)} onDone={backToNames} />
          ) : screen.kind === 'pin' ? (
            <PinPad person={screen.person} busy={busy} error={problem} onBack={backToNames} onSubmit={(pin) => void pinPunch(screen.person, pin)} />
          ) : (
            <>
              <div className="kiosk-tools">
                <h2>{atx.tapYourName}</h2>
                <input type="search" aria-label={atx.findName} placeholder={atx.findName} value={find} onChange={(e) => setFind(e.target.value)} />
              </div>
              {problem && (
                <p className="kiosk-error" role="alert">
                  {problem}
                </p>
              )}
              {!shown.length && find ? <p>{atx.noMatch}</p> : null}
              <ul className="kiosk-people">
                {shown.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="kiosk-person" onClick={() => setScreen({ kind: 'pin', person: p })}>
                      <Face person={p} />
                      {p.name}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
