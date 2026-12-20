import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, type RouteObject, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '../auth/AuthContext';
import type { StoriesClaims } from '../auth/claims';
import { memberRoutes } from '../memberRoutes';
import { paths } from '../paths';
import { routes } from '../routes';
import { InstallApp, isIosSafari, listenForInstall, runsInstalled } from '../shared/InstallApp';
import { t } from '../strings';
import { fakeAuth } from './fakeAuth';

// The console's bell listens to the database, which these tests don't have.
vi.mock('../data/notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/notifications')>()),
  watchNotifications: () => () => undefined,
}));

// "Install app": the browser's own install question where it offers one (kept from page load), Safari's steps on an
// iPhone or iPad, and nothing when the app already runs installed or the browser offers neither.

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const DESKTOP_CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const device = (userAgent: string, platform = 'Linux', maxTouchPoints = 0) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(platform);
  // Not in jsdom: given for the test, taken away after it.
  Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => maxTouchPoints });
};
const standalone = (on: boolean) => {
  window.matchMedia = ((query: string) => ({ matches: on && query === '(display-mode: standalone)', media: query })) as unknown as typeof window.matchMedia;
};

/** The browser's `beforeinstallprompt`, with what the person answers. */
function offerInstall(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(async () => undefined),
    userChoice: Promise.resolve({ outcome }),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

let stop = () => undefined as void;
const matchMedia = window.matchMedia;
beforeEach(() => {
  stop = listenForInstall(window);
  standalone(false);
});
afterEach(() => {
  act(() => stop());
  vi.restoreAllMocks();
  delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
  window.matchMedia = matchMedia;
});

describe('Install app', () => {
  it('knows Safari on an iPhone or iPad from other iOS browsers and from other phones', () => {
    expect(isIosSafari({ userAgent: IPHONE_SAFARI, platform: 'iPhone', maxTouchPoints: 5 })).toBe(true);
    expect(isIosSafari({ userAgent: IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isIosSafari({ userAgent: IPAD_AS_MAC, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false); // A Mac.
    expect(isIosSafari({ userAgent: IPHONE_CHROME, platform: 'iPhone', maxTouchPoints: 5 })).toBe(false);
    expect(isIosSafari({ userAgent: ANDROID_CHROME, platform: 'Linux armv8l', maxTouchPoints: 5 })).toBe(false);
  });

  it("offers the browser's install question from the app's own button, once", async () => {
    device(DESKTOP_CHROME);
    const user = userEvent.setup();
    const onPrompted = vi.fn();
    render(<InstallApp onPrompted={onPrompted} />);
    expect(screen.queryByRole('button', { name: t.installApp })).toBeNull();

    const offer = offerInstall();
    // The browser's own banner is held back: the app shows the offer where people look for it.
    expect(offer.defaultPrevented).toBe(true);
    await user.click(screen.getByRole('button', { name: t.installApp }));
    expect(offer.prompt).toHaveBeenCalledTimes(1);
    expect(onPrompted).toHaveBeenCalledTimes(1);
    // A question is answered once; the browser offers it again if it may.
    expect(screen.queryByRole('button', { name: t.installApp })).toBeNull();
    offerInstall();
    expect(screen.getByRole('button', { name: t.installApp })).toBeInTheDocument();
  });

  it('hides once installed, and inside the installed app', () => {
    device(ANDROID_CHROME);
    const view = render(<InstallApp />);
    offerInstall();
    expect(screen.getByRole('button', { name: t.installApp })).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.queryByRole('button', { name: t.installApp })).toBeNull();

    standalone(true);
    expect(runsInstalled()).toBe(true);
    offerInstall();
    view.rerender(<InstallApp key="again" />);
    expect(screen.queryByRole('button', { name: t.installApp })).toBeNull();
  });

  it("shows Safari's steps on an iPhone, opened and closed from the button or with Escape", async () => {
    device(IPHONE_SAFARI, 'iPhone', 5);
    const user = userEvent.setup();
    render(<InstallApp />);
    const button = screen.getByRole('button', { name: t.installApp });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText(t.installIosShare)).not.toBeVisible();

    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const steps = screen.getByRole('list');
    expect(button).toHaveAttribute('aria-controls', steps.id);
    expect(steps).toHaveTextContent(t.installIosShare);
    expect(steps).toHaveTextContent(t.installIosAdd);

    await user.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
    expect(screen.getByText(t.installIosShare)).not.toBeVisible();
  });

  it('shows nothing where the browser offers neither (another iPhone browser, a computer without the offer)', () => {
    device(IPHONE_CHROME, 'iPhone', 5);
    const view = render(<InstallApp />);
    expect(view.container).toBeEmptyDOMElement();
    view.unmount();
    device(DESKTOP_CHROME);
    expect(render(<InstallApp />).container).toBeEmptyDOMElement();
  });
});

describe('Install app in the apps', () => {
  const sam = { uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true };
  const open = (appRoutes: RouteObject[], path: string, claims: StoriesClaims) =>
    render(
      <AuthProvider repo={fakeAuth(sam, claims)}>
        <RouterProvider router={createMemoryRouter(appRoutes, { initialEntries: [path] })} />
      </AuthProvider>,
    );

  it("is in the staff console's account menu, which closes as the browser asks", async () => {
    device(DESKTOP_CHROME);
    const user = userEvent.setup();
    open(routes, paths.adminVersions, { v: 1, sa: true, o: {} });
    const account = await screen.findByRole('button', { name: new RegExp(t.accountMenu) });
    const offer = offerInstall();
    await user.click(account);
    await user.click(within(document.getElementById(account.getAttribute('aria-controls')!)!).getByRole('button', { name: t.installApp }));
    expect(offer.prompt).toHaveBeenCalledTimes(1);
    expect(account).toHaveAttribute('aria-expanded', 'false');
    expect(account).toHaveFocus();
  });

  it("is in the member area's header", async () => {
    device(ANDROID_CHROME);
    open(memberRoutes, paths.profile, { v: 1, sa: false, o: {} });
    await screen.findByRole('heading', { level: 1, name: t.navProfile });
    expect(screen.queryByRole('button', { name: t.installApp })).toBeNull();
    offerInstall();
    await waitFor(() => expect(within(document.querySelector<HTMLElement>('.m-header')!).getByRole('button', { name: t.installApp })).toBeInTheDocument());
  });
});
