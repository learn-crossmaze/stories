import { NO_CLAIMS, type StoriesClaims } from '../auth/claims';
import type { AppUser } from '../auth/models';
import type { AuthRepository, UserProfile } from '../auth/repository';

/** In-memory AuthRepository: any 8+ char password signs in; `fail` forces an error. */
export function fakeAuth(initial: AppUser | null = null, claims: StoriesClaims = NO_CLAIMS) {
  let user = initial;
  const listeners = new Set<(u: AppUser | null) => void>();
  const emit = () => listeners.forEach((l) => l(user));
  const repo: AuthRepository & {
    fail?: Error;
    claims: StoriesClaims;
    /** What each sign-in asked for (keepSignedIn), in order. */
    kept: boolean[];
    /** When the session began (ms); now, unless a test says otherwise. */
    signedInAtMs: number | null;
  } = {
    claims,
    kept: [],
    signedInAtMs: null,
    onChange(cb) {
      listeners.add(cb);
      cb(user);
      return () => listeners.delete(cb);
    },
    async signInWithEmail(email) {
      if (repo.fail) throw repo.fail;
      user = { uid: 'u1', email, displayName: null, emailVerified: true };
      emit();
    },
    async createAccount(fullName, email) {
      if (repo.fail) throw repo.fail;
      user = { uid: 'u1', email, displayName: fullName, emailVerified: false };
      emit();
    },
    async signInWithGoogle() {
      if (repo.fail) throw repo.fail;
    },
    async signInWithZoho() {
      if (repo.fail) throw repo.fail;
      user = { uid: 'u1', email: 'staff@storiesforall.in', displayName: 'Staff', emailVerified: true };
      emit();
    },
    async sendPasswordReset() {
      if (repo.fail) throw repo.fail;
    },
    async keepSignedIn(keep) {
      repo.kept.push(keep);
    },
    async signedInAt() {
      return user ? (repo.signedInAtMs ?? Date.now()) : null;
    },
    async signOut() {
      user = null;
      emit();
    },
    getClaims: async () => repo.claims,
    watchProfile(uid, cb) {
      const profile: UserProfile = {
        uid, displayName: user?.displayName ?? null, email: user?.email ?? null,
        platformRoles: repo.claims.sa ? ['SUPER_ADMIN'] : [], claimsVersion: repo.claims.v, status: 'ACTIVE',
      };
      cb(profile);
      return () => undefined;
    },
    ensureProfile: async () => undefined,
    resendVerification: async () => undefined,
    reload: async () => undefined,
  };
  return repo;
}
