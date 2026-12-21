import './styles.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';

import { applyAppearance, loadAppearance } from './shared/appearance';
import { AuthProvider } from './auth/AuthContext';
import { firebaseAuthRepository } from './auth/repository';
import { initFirebase } from './config/firebase';
import { setServices } from './data/services';
import { routes } from './routes';
import { listenForInstall } from './shared/InstallApp';
import { installGlobalErrorReporting, reportError, sendErrorsToServer } from './shared/reportError';
import { installChunkReload } from './shared/staleChunks';

installGlobalErrorReporting();
// Failures people meet are sent to the server's error reports (masked; shared/reportError.ts). Production only:
// development has no /api/client-error (no Hosting in front of Vite).
if (import.meta.env.PROD) sendErrorsToServer({ app: 'staff', routes });
installChunkReload();
listenForInstall();

// Installable, with a page of its own when offline: the service worker is in production builds only (src/sw.js), so
// development always runs fresh code. It never keeps library data, and pages always come from the network.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined); // Not offered (private window, old browser): the app works as before.
  });
}

// Personal appearance; a "system" theme follows the device's light/dark switch while the app is open.
applyAppearance(loadAppearance());
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => applyAppearance(loadAppearance()));

const root = createRoot(document.getElementById('root')!);

try {
  const { app, auth, db, fns } = initFirebase();
  setServices({ db, fns, app });
  const repo = firebaseAuthRepository(auth, db, fns);
  const router = createBrowserRouter(routes);
  root.render(
    <StrictMode>
      <AuthProvider repo={repo}>
        <RouterProvider router={router} />
      </AuthProvider>
    </StrictMode>,
  );
} catch (e) {
  // Never leave a blank page: show what failed so it can be fixed.
  reportError(e, 'startup');
  root.render(
    <div className="empty-state" role="alert">
      <h2>StoryMaze couldn't start</h2>
      <p>{e instanceof Error ? e.message : String(e)}</p>
    </div>,
  );
}
