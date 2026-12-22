// The check-in kiosk (app.storymaze.in/kiosk; docs/HRMS.md §8, "Check-in kiosk"): a tablet at the branch door
// where staff check in and out by choosing their name and entering their PIN, or by scanning their staff card. No one
// is signed in: the device keeps the kiosk's key (set up from the Kiosks page) and talks to /api/kiosk. It shows the
// time and a friendly answer, never anyone's details beyond first names and photos, sleeps outside the branch's hours
// (a tap wakes it a while), and can be installed as a full-screen app.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CameraScanner } from '../admin/components/CameraScanner';
import { useFullSize } from '../shared/appearance';
import { isBrandColor } from '../shared/brandColor';
import { KIOSK_KEY_STORE, KioskError, type KioskPerson, kioskPunch, type KioskPunched, kioskRoster, kioskState, type KioskState } from '../data/kiosk';
import { paths } from '../paths';
import { atx } from '../strings/attendance';

/** How often the page asks what to show (the time, sleep), and how often it reads the names again. */
const STATE_MS = 5 * 60_000;
const ROSTER_MS = 30 * 60_000;
/** The PIN screen and the answer go back to the names by themselves after this long. */
const PIN_IDLE_MS = 30_000;
const DONE_MS = 5_000;
const MAX_PIN = 6;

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

function Face({ person, large }: { person: { name: string; photoUrl: string | null }; large?: boolean }) {
  return person.photoUrl ? (
    <img className={`kiosk-face${large ? ' kiosk-face-lg' : ''}`} src={person.photoUrl} alt={atx.photoOf(person.name)} />
  ) : (
    <span className={`kiosk-face${large ? ' kiosk-face-lg' : ''}`} aria-hidden="true">
      {person.name.slice(0, 1).toUpperCase()}
    </span>
  );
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

function NotSetUp({ off }: { off: boolean }) {
  return (
    <main className="kiosk">
      <div className="kiosk-main kiosk-done">
        <h1>{atx.kioskNotSetUpTitle}</h1>
        {off && <p className="kiosk-error">{atx.kioskWasOff}</p>}
        <p>{atx.kioskNotSetUp}</p>
        <a className="btn btn-filled" href={paths.signIn}>
          {atx.signIn}
        </a>
      </div>
    </main>
  );
}

type Screen = { kind: 'names' } | { kind: 'pin'; person: KioskPerson } | { kind: 'scan' } | { kind: 'done'; result: KioskPunched };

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
      <h1 id="kiosk-pin-title">{atx.enterPin(person.name)}</h1>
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

function Done({ result, onDone }: { result: KioskPunched; onDone: () => void }) {
  useEffect(() => {
    const t = window.setTimeout(onDone, DONE_MS);
    return () => window.clearTimeout(t);
  }, [onDone]);
  const time = clock.format(new Date(result.at));
  return (
    <button type="button" className="kiosk-done kiosk-done-button" onClick={onDone}>
      <Face person={result} large />
      <strong role="status">{result.punch === 'IN' ? atx.checkedIn(atx.greeting(hourIST(result.at)), result.name, time) : atx.checkedOut(result.name, time)}</strong>
      {result.punch === 'IN' && result.late && <span>{atx.lateNote(result.lateMinutes)}</span>}
    </button>
  );
}

/** Words for a refusal: the server's own, or the kiosk's for a lost connection. */
const problemText = (e: unknown) => (e instanceof KioskError ? (e.reason === 'NETWORK' ? atx.noConnection : e.message || atx.kioskTrouble) : atx.kioskTrouble);

export function KioskPage() {
  useKioskManifest();
  // A tablet touched from arm's length: never the console's smaller size on this screen.
  useFullSize();
  const [key, setKey] = useState(storedKey);
  const [switchedOff, setSwitchedOff] = useState(false);
  const [state, setState] = useState<KioskState | null>(null);
  const [offset, setOffset] = useState(0);
  const [people, setPeople] = useState<KioskPerson[]>([]);
  const [now, setNow] = useState(Date.now());
  const [screen, setScreen] = useState<Screen>({ kind: 'names' });
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [wokenUntil, setWokenUntil] = useState(0);
  const typed = useRef('');

  const forget = useCallback(() => {
    try {
      localStorage.removeItem(KIOSK_KEY_STORE);
    } catch {
      /* nothing kept */
    }
    setSwitchedOff(true);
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
      setState(s);
      setOffset(s.now - Date.now());
      setProblem(null);
    } catch (e) {
      failed(e);
    }
  }, [key, failed]);
  const loadRoster = useCallback(async () => {
    if (!key) return;
    try {
      setPeople(await kioskRoster(key));
    } catch (e) {
      failed(e);
    }
  }, [key, failed]);

  useEffect(() => {
    void loadState();
    void loadRoster();
    const s = window.setInterval(() => void loadState(), STATE_MS);
    const r = window.setInterval(() => void loadRoster(), ROSTER_MS);
    return () => {
      window.clearInterval(s);
      window.clearInterval(r);
    };
  }, [loadState, loadRoster]);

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

  const punch = useCallback(
    async (proof: { employeeId: string; pin: string } | { card: string }) => {
      if (!key) return;
      setBusy(true);
      setProblem(null);
      try {
        setScreen({ kind: 'done', result: await kioskPunch(key, proof, !!state?.needsPosition) });
        setFind('');
      } catch (e) {
        failed(e);
      } finally {
        setBusy(false);
      }
    },
    [key, failed, state?.needsPosition],
  );

  // A USB or Bluetooth scanner types the card's code and Enter, wherever the focus is (not in the name search).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement | null)?.tagName === 'INPUT') return;
      if (e.key === 'Enter') {
        const text = typed.current;
        typed.current = '';
        if (text.startsWith('STORIES-STAFF:')) void punch({ card: text });
      } else if (e.key.length === 1) typed.current = (typed.current + e.key).slice(-60);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [punch]);

  const backToNames = useCallback(() => {
    setScreen({ kind: 'names' });
    setProblem(null);
  }, []);
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return q ? people.filter((p) => p.name.toLowerCase().includes(q)) : people;
  }, [people, find]);

  if (!key) return <NotSetUp off={switchedOff} />;
  // The organization's colour (Master control → Branding), else StoryMaze's own.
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
      <div className="kiosk-main">
        {screen.kind === 'done' ? (
          <Done result={screen.result} onDone={backToNames} />
        ) : screen.kind === 'pin' ? (
          <PinPad person={screen.person} busy={busy} error={problem} onBack={backToNames} onSubmit={(pin) => void punch({ employeeId: screen.person.id, pin })} />
        ) : screen.kind === 'scan' ? (
          <section className="kiosk-scan" aria-label={atx.scanCard}>
            <CameraScanner continuous={false} hint={atx.scanHint} onClose={backToNames} onDetect={(text) => void punch({ card: text })} />
            {problem && (
              <p className="kiosk-error" role="alert">
                {problem}
              </p>
            )}
          </section>
        ) : (
          <>
            <div className="kiosk-tools">
              <h1>{atx.tapYourName}</h1>
              <input type="search" aria-label={atx.findName} placeholder={atx.findName} value={find} onChange={(e) => setFind(e.target.value)} />
              <button type="button" className="btn btn-outlined" onClick={() => setScreen({ kind: 'scan' })}>
                {atx.scanCard}
              </button>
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
    </main>
  );
}
