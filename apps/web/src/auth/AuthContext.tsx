import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';

import { onSecondStepRequired } from '../data/api';

import { NO_CLAIMS, type StoriesClaims, stepWaiting } from './claims';
import type { AppUser } from './models';
import type { AuthRepository, UserProfile } from './repository';

interface AuthState {
  repo: AuthRepository;
  /** `undefined` until the first auth event arrives. */
  user: AppUser | null | undefined;
  claims: StoriesClaims;
  profile: UserProfile | null;
  /**
   * This sign-in must still pass the second sign-in step (docs/RBAC.md §4.2): its token says so, or the server
   * refused a call for it (SECOND_STEP_REQUIRED) before the token caught up. auth/SecondStep.tsx asks for the code.
   */
  stepPending: boolean;
  /** Fetches a new ID token and its claims (after the step: the server has added this sign-in to them). */
  refreshClaims: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ repo, children }: { repo: AuthRepository; children: ReactNode }) {
  const [user, setUser] = useState<AppUser | null | undefined>(undefined);
  const [claims, setClaims] = useState<StoriesClaims>(NO_CLAIMS);
  const [profile, setProfile] = useState<UserProfile | null>(null);

  useEffect(
    () =>
      repo.onChange((u) => {
        // Resolve claims before exposing the user so guards never see a
        // signed-in user with not-yet-loaded permissions.
        if (!u) {
          setClaims(NO_CLAIMS);
          setUser(null);
          return;
        }
        repo.getClaims().then(
          (c) => {
            setClaims(c);
            setUser(u);
          },
          () => setUser(u),
        );
      }),
    [repo],
  );

  // The server asked for the step: kept until the token is fetched again (refreshClaims) or another person signs in.
  const [stepAsked, setStepAsked] = useState(false);
  useEffect(() => onSecondStepRequired(() => setStepAsked(true)), []);
  const uid = user?.uid;
  useEffect(() => setStepAsked(false), [uid]);
  const refreshClaims = useCallback(async () => {
    setClaims(await repo.getClaims(true));
    setStepAsked(false);
  }, [repo]);

  useEffect(() => {
    if (!uid) {
      setProfile(null);
      return;
    }
    let ensured = false;
    return repo.watchProfile(uid, (p) => {
      setProfile(p);
      if (!p && !ensured) {
        ensured = true;
        repo.ensureProfile().catch((e) => console.warn('ensureProfile failed', e));
      }
    });
  }, [repo, uid]);

  // Roles changed on the server (claims sync bumps claimsVersion): refresh the
  // ID token so rules and the UI see the new permissions within seconds.
  const serverVersion = profile?.claimsVersion ?? 0;
  useEffect(() => {
    if (uid && serverVersion > claims.v) repo.getClaims(true).then(setClaims, () => undefined);
  }, [repo, uid, serverVersion, claims.v]);

  const stepPending = !!user && (stepAsked || stepWaiting(claims));
  return <AuthContext.Provider value={{ repo, user, claims, profile, stepPending, refreshClaims }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
