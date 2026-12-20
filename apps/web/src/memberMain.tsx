import '@fontsource/poppins/600.css';
import '@fontsource/poppins/700.css';
import '@fontsource-variable/nunito';
import './styles.css';
import './member/memberTheme.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { AuthProvider } from './auth/AuthContext';
import { firebaseAuthRepository } from './auth/repository';
import { initFirebase } from './config/firebase';
import { setServices } from './data/services';
import { memberRoutes } from './memberRoutes';
import { applyAppearance, loadAppearance } from './shared/appearance';
import { listenForInstall } from './shared/InstallApp';
import { installGlobalErrorReporting, reportError, sendErrorsToServer } from './shared/reportError';
import { installChunkReload } from './shared/staleChunks';

// The member area: members' pages only, served by the website at /account (vite.member.config.ts, docs/SITE.md).
export const MEMBER_BASE = '/account';

installGlobalErrorReporting();
// Failures members meet are sent to the server's error reports (masked; shared/reportError.ts). Production only.
if (import.meta.env.PROD) sendErrorsToServer({ app: 'member', routes: memberRoutes, basename: MEMBER_BASE });
installChunkReload();
// "Install app" in the header (shared/InstallApp.tsx): the browser offers it once, right after loading.
listenForInstall();
applyAppearance(loadAppearance());
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => applyAppearance(loadAppearance()));

// Installable and usable offline (the app shell, and the ID card on Profile): the service worker is in production
// builds only (src/member/sw.js), so development always runs fresh code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(`${MEMBER_BASE}/sw.js`, { scope: `${MEMBER_BASE}/` }).catch(() => undefined); // Not offered (private window, old browser): the site works as before.
  });
}
const root = createRoot(document.getElementById('root')!);

try {
  const { app, auth, db, fns } = initFirebase();
  setServices({ db, fns, app });
  const repo = firebaseAuthRepository(auth, db, fns);
  const router = createBrowserRouter(memberRoutes, { basename: MEMBER_BASE });
  root.render(
    <StrictMode>
      <AuthProvider repo={repo}>
        <RouterProvider router={router} />
      </AuthProvider>
    </StrictMode>,
  );
} catch (e) {
  reportError(e, 'startup');
  root.render(
    <div className="empty-state" role="alert">
      <h2>Your account couldn't open</h2>
      <p>{e instanceof Error ? e.message : String(e)}</p>
    </div>,
  );
}
