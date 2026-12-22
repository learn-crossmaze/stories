import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';

import { useAuth } from './auth/AuthContext';
import { can, isStaff, staffHome } from './auth/claims';
import { SecondStepGate } from './auth/SecondStep';
import { useSessionLimit } from './auth/session';
import { env } from './config/env';
import { SetupPage } from './public/Setup';
import { SignInPage } from './public/SignIn';
import { keepScanPairing, pendingScanPairing, SCAN_SCREEN_PERMS } from './data/scanPhoneStore';
import { authRedirect, paths } from './paths';
import { RouteError } from './shared/RouteError';
import { t } from './strings';

// The staff app (app.storymaze.in). Members don't use it: their pages are the member area on the website
// (memberRoutes.tsx, served at storymaze.in/account); anyone who isn't staff is sent there.
// The console's code starts downloading now, while sign-in is still being checked, not after it. The import must
// stay dynamic (AdminShell imports this file), and `lazy` asks again by itself, so a failed first try is retried
// when the console is shown.
const loadAdminApp = () => import('./admin/AdminApp');
const AdminApp = lazy(loadAdminApp);
void loadAdminApp().catch(() => undefined);

/** Where a page of the old member app lives now: the same path inside the member area. */
export const memberAreaUrl = (path = '/') => `${env.memberUrl}${path === '/' ? '' : path}`;

/** Leaves the staff app for the member area (a full page load: it's another site). */
export function ToMemberArea({ path }: { path?: string }) {
  const { pathname } = useLocation();
  const target = memberAreaUrl(path ?? pathname);
  useEffect(() => {
    window.location.replace(target);
  }, [target]);
  return (
    <p className="loading">
      {t.toMemberArea} <a href={target}>{t.toMemberAreaLink}</a>
    </p>
  );
}

function AuthGate() {
  const { user, claims } = useAuth();
  const { pathname } = useLocation();
  // A scanner phone that opened its pairing link before anyone signed in goes on to the Scan screen to pair, if the
  // person signed in may open it in the phone's organisation. Anyone else would only meet a refused page there, at
  // every sign-in: the phone forgets the link instead (docs/DEVICES.md §2).
  const pairing = user && isStaff(claims) ? pendingScanPairing() : null;
  const mayPair = !!pairing && SCAN_SCREEN_PERMS.some((p) => can(claims, p, pairing.orgId));
  const forget = !!pairing && !mayPair;
  useEffect(() => {
    if (forget) keepScanPairing(null);
  }, [forget]);
  // Wait for the first auth event (and its claims) before deciding.
  if (user === undefined) return <p className="loading">{t.loading}</p>;
  const home = isStaff(claims) ? (mayPair ? paths.adminScan : staffHome(claims)) : null;
  const target = authRedirect(user !== null, pathname, home);
  return target ? <Navigate to={target} replace /> : <Outlet />;
}

/**
 * Only staff reach the console; everyone else goes to the member area. The server enforces the real boundary.
 * A console session lasts at most as long as auth/session.ts allows (kept signed in or not), then signs out.
 * Someone whose roles ask for the second sign-in step enters their code first (auth/SecondStep.tsx): the console,
 * and everything it reads, is mounted only once this sign-in has passed it.
 */
function StaffGate() {
  const { claims } = useAuth();
  useSessionLimit();
  if (!isStaff(claims)) return <ToMemberArea path="/" />;
  return (
    <SecondStepGate>
      <Suspense fallback={<p className="loading">{t.loading}</p>}>
        <AdminApp />
      </Suspense>
    </SecondStepGate>
  );
}

/** "/": staff go to their start page, everyone else to the member area. */
function Home() {
  const { claims } = useAuth();
  const { pathname } = useLocation();
  if (isStaff(claims) && pathname === paths.home) return <Navigate to={staffHome(claims)} replace />;
  return <ToMemberArea />;
}

// The check-in kiosk: no one is signed in on it (it has the kiosk's own key), so it stays outside the sign-in gate.
const KioskPage = lazy(async () => ({ default: (await import('./kiosk/KioskPage')).KioskPage }));
// An invitation's link: opened before the person has any role (often before they have signed in), so outside the gate too.
const InvitePage = lazy(async () => ({ default: (await import('./public/Invite')).InvitePage }));
// A scanner phone's pairing link: opened before anyone signs in on the phone, so outside the gate too (docs/DEVICES.md §2).
const ScanPairPage = lazy(async () => ({ default: (await import('./scan/ScanPair')).ScanPairPage }));

export const routes = [
  {
    path: paths.kiosk,
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={<p className="loading">{t.loading}</p>}>
        <KioskPage />
      </Suspense>
    ),
  },
  {
    path: paths.scanPair,
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={<p className="loading">{t.loading}</p>}>
        <ScanPairPage />
      </Suspense>
    ),
  },
  {
    path: paths.invite,
    errorElement: <RouteError />,
    element: (
      <Suspense fallback={<p className="loading">{t.loading}</p>}>
        <InvitePage />
      </Suspense>
    ),
  },
  {
    element: <AuthGate />,
    // A page that fails to render or load (e.g. a chunk from before a deploy) shows this, not a blank screen.
    errorElement: <RouteError />,
    children: [
      { path: paths.signIn, element: <SignInPage /> },
      { path: paths.setup, element: <SetupPage /> },
      // One console with one menu for every staff page (one shell, so moving between sections keeps it).
      {
        element: <StaffGate />,
        children: [`${paths.admin}/*`, `${paths.web}/*`, `${paths.ops}/*`, `${paths.staff}/*`].map((path) => ({ path, element: null })),
      },
      { path: paths.home, element: <Home /> },
      { path: '*', element: <Navigate to={paths.home} replace /> },
    ],
  },
];
