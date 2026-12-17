import { type KeyboardEvent, useId, useRef, useState, useSyncExternalStore } from 'react';

import { t } from '../strings';
import { Icon } from './ui';

// "Install app" (as in LITMUS): Chrome, Edge and Android offer their install prompt, kept here from the moment the
// page loads and shown from the app's own menu instead of the browser's banner; on iPhone and iPad, Safari installs
// from its Share menu, so the button shows those steps instead. Nothing shows once the app runs installed, or where
// the browser offers neither.

/** The browser's `beforeinstallprompt` event (Chromium only, so not in the DOM types). */
export interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let waiting: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const offered = () => waiting;

/** Listens from the start: the browser offers the prompt once, usually right after the page loads. */
export function listenForInstall(w: Window = window) {
  const onOffer = (e: Event) => {
    e.preventDefault(); // Offered from the app's own menu instead of the browser's banner.
    waiting = e as InstallPromptEvent;
    changed();
  };
  const onInstalled = () => {
    waiting = null;
    changed();
  };
  w.addEventListener('beforeinstallprompt', onOffer);
  w.addEventListener('appinstalled', onInstalled);
  return () => {
    w.removeEventListener('beforeinstallprompt', onOffer);
    w.removeEventListener('appinstalled', onInstalled);
    onInstalled();
  };
}

/** Opened as the installed app (from the home screen or the app list), not in a browser tab. */
export const runsInstalled = (w: Window = window) =>
  w.matchMedia?.('(display-mode: standalone)').matches === true || (w.navigator as Navigator & { standalone?: boolean }).standalone === true;

/** Safari on an iPhone or iPad (iPadOS says it is a Mac with a touch screen); other iOS browsers name themselves. */
export function isIosSafari(nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> = navigator) {
  const apple = /iPhone|iPad|iPod/i.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
  return apple && /Safari\//.test(nav.userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(nav.userAgent);
}

/**
 * "Install app" where the browser allows it. `onPrompted` runs as the browser's own install question opens (the
 * account menu closes then).
 */
export function InstallApp({ className, onPrompted }: { className?: string; onPrompted?: () => void }) {
  const prompt = useSyncExternalStore(subscribe, offered, () => null);
  const [steps, setSteps] = useState(false);
  const stepsId = useId();
  const button = useRef<HTMLButtonElement>(null);
  if (runsInstalled()) return null;
  const label = (
    <>
      <Icon name="download" /> <span className="install-label">{t.installApp}</span>
    </>
  );
  if (prompt) {
    const install = async () => {
      // A prompt answers once: whatever the person chooses, the browser offers it again if it may.
      waiting = null;
      changed();
      onPrompted?.();
      try {
        await prompt.prompt();
        await prompt.userChoice;
      } catch {
        // Already used, or the browser changed its mind: nothing to do.
      }
    };
    return (
      <button type="button" className={className} onClick={() => void install()}>
        {label}
      </button>
    );
  }
  if (!isIosSafari()) return null;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && steps) {
      setSteps(false);
      button.current?.focus();
    }
  };
  return (
    <div className="install-app" onKeyDown={onKeyDown}>
      <button ref={button} type="button" className={className} aria-expanded={steps} aria-controls={stepsId} onClick={() => setSteps((s) => !s)}>
        {label}
      </button>
      <ol id={stepsId} className="install-steps" hidden={!steps}>
        <li>{t.installIosShare}</li>
        <li>{t.installIosAdd}</li>
      </ol>
    </div>
  );
}
