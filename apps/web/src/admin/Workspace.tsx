import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { useAuth } from '../auth/AuthContext';
import { branchScope, type StoriesClaims } from '../auth/claims';
import { type ModuleConfig, type ModuleKey, type ModuleState, type ModuleStates, NO_SWITCHES, readHeadOfficeSwitches, readModules, seenConfig, seenSwitches, workingState } from '../data/modules';
import { type Branch, getOrgs, listAllOrgs, listBranches, type Org } from '../data/org';
import { useAsync } from '../shared/useAsync';

interface Workspace {
  orgs: Org[];
  orgsLoading: boolean;
  orgsError: string | null;
  reloadOrgs: () => void;
  org: Org | null;
  setOrgId: (id: string) => void;
  branches: Branch[];
  branchesLoading: boolean;
  branchesError: string | null;
  reloadBranches: () => void;
  branchName: (id: string) => string;
  /** Active branches the user works at in this org (all, for org-wide roles). */
  myBranches: Branch[];
  /**
   * The branch the user is working at right now (desk, inventory, members). Null for someone with no branch, and
   * while "All branches" is picked: a page that works at one branch then asks for one (`NeedBranch`, D181).
   */
  branch: Branch | null;
  setBranchId: (id: string) => void;
  /**
   * Whether the top bar offers "All branches": for someone whose access covers every branch of an organization with
   * more than one (D181). A person limited to some branches works at one at a time.
   */
  seesAllBranches: boolean;
  /** "All branches" is picked: the Dashboard and the main lists show every branch, each row with its branch. */
  allBranches: boolean;
  setAllBranches: () => void;
  /**
   * The organization's module switches (Master Control → Modules) as the person meets them (Upcoming is Off but for a
   * Super Admin, `seenConfig`); every module's standard state until they are in.
   */
  modules: ModuleConfig;
  /**
   * True until the switches of the organization (and head office's, for the website) are in. What reads a module's
   * data waits for this, so nothing is asked of a module that turns out to be Off, nor skipped for one switched On.
   */
  modulesLoading: boolean;
  reloadModules: () => void;
  /**
   * A module's state where the person is working: at the branch chosen in the top bar, or the organization's for
   * someone with no branch; head office's for the website, which is theirs. The menu, Quick find and the Dashboard
   * follow it; the server checks every call itself. 'UPCOMING' only for a Super Admin (D94): use `inUse` to ask
   * whether it can be used.
   */
  moduleState: (key: ModuleKey) => ModuleState;
}

const WorkspaceContext = createContext<Workspace | null>(null);

const storageKey = (uid: string) => `stories.org.${uid}`;
const readStored = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const writeStored = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable: selection just isn't remembered */
  }
};

/**
 * The organization whose branches to read while the organizations themselves are still loading: the one this
 * browser remembers, if the person is still in it, else the first by id (the same choice the loaded list makes).
 * A Super Admin's list is not in their claims, so only the remembered one is known. A wrong guess costs one read.
 */
export function likelyOrgId(claims: Pick<StoriesClaims, 'sa' | 'o'>, stored: string | null): string | null {
  if (claims.sa) return stored;
  if (stored && Object.hasOwn(claims.o, stored)) return stored;
  return Object.keys(claims.o).sort()[0] ?? null;
}

const NO_BRANCHES: Branch[] = [];
/** What the browser remembers for "All branches" in place of a branch id. */
export const ALL_PICK = '*';
const NO_STATES: ModuleStates = {};

/** The organization the staff member is working in (remembered per browser). */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user, claims } = useAuth();
  const uid = user?.uid ?? '';
  const orgIds = Object.keys(claims.o).sort().join(',');
  const orgs = useAsync(() => (claims.sa ? listAllOrgs() : getOrgs(orgIds ? orgIds.split(',') : [])), [claims.sa, orgIds]);
  const [orgId, setOrgIdState] = useState<string | null>(() => readStored(storageKey(uid)));
  const [branchPick, setBranchPick] = useState<string | null>(null);

  const list = useMemo(() => orgs.data ?? [], [orgs.data]);
  const org = list.find((o) => o.id === orgId) ?? list[0] ?? null;

  // Branches are read alongside the organizations, not after them. The rows carry the organization they belong
  // to and are used only once that organization is the one resolved, so a wrong guess or a switch never pairs an
  // organization with another's branches.
  const branchOrgId = org?.id ?? (orgs.loading ? likelyOrgId(claims, orgId) : null);
  const reading = useRef<string | null>(null);
  const branches = useAsync(() => {
    reading.current = branchOrgId;
    return branchOrgId ? listBranches(branchOrgId).then((rows) => ({ orgId: branchOrgId, rows })) : Promise.resolve(null);
  }, [branchOrgId]);
  const mine = !!org && branches.data?.orgId === org.id;
  // useAsync starts a read in an effect, so for one render after the organization changes its error is still the
  // previous organization's.
  const failed = !!org && reading.current === org.id ? branches.error : null;

  useEffect(() => {
    if (!org || org.id === orgId) return;
    setOrgIdState(org.id);
    // Remembered also for someone who never used the switcher, so the next visit can read its branches at once.
    writeStored(storageKey(uid), org.id);
  }, [org, orgId, uid]);

  const setOrgId = useCallback(
    (id: string) => {
      setOrgIdState(id);
      setBranchPick(null);
      writeStored(storageKey(uid), id);
    },
    [uid],
  );

  const branchList = mine ? branches.data!.rows : NO_BRANCHES;
  // The scope as a plain value: branchScope gives a new list on every call.
  const scopeKey = org ? JSON.stringify(branchScope(claims, org.id)) : '[]';
  const myBranches = useMemo(() => {
    const scope = JSON.parse(scopeKey) as string[] | 'ALL';
    return branchList.filter((b) => b.status === 'ACTIVE' && (scope === 'ALL' || scope.includes(b.id)));
  }, [branchList, scopeKey]);
  const branchKey = `stories.branch.${uid}.${org?.id ?? ''}`;
  const pickedId = branchPick ?? readStored(branchKey);
  const seesAllBranches = scopeKey === '"ALL"' && myBranches.length > 1;
  // "All branches" only for someone it is offered to: an access narrowed since it was picked falls back to a branch.
  const allBranches = seesAllBranches && pickedId === ALL_PICK;
  const branch = allBranches ? null : (myBranches.find((b) => b.id === pickedId) ?? myBranches[0] ?? null);
  const setAllBranches = useCallback(() => {
    setBranchPick(ALL_PICK);
    writeStored(branchKey, ALL_PICK);
  }, [branchKey]);
  const setBranchId = useCallback(
    (id: string) => {
      setBranchPick(id);
      writeStored(branchKey, id);
    },
    [branchKey],
  );
  const branchName = useCallback((id: string) => (id === '*' ? '*' : (branchList.find((b) => b.id === id)?.name ?? id)), [branchList]);
  // Read once per organization: a switch changed elsewhere shows on the next visit (the server refuses at once).
  const switches = useAsync(() => (org ? readModules(org.id).then((cfg) => ({ orgId: org.id, cfg })) : Promise.resolve(null)), [org?.id]);
  // Head office's switch of the website, whichever organization the person works in.
  const headOffice = useAsync(() => (uid ? readHeadOfficeSwitches() : Promise.resolve(NO_STATES)), [uid]);
  // As the person meets them: Upcoming is Off but for a Super Admin (D94), so no page or menu shows it to staff.
  const rawModules = switches.data && switches.data.orgId === org?.id ? switches.data.cfg : NO_SWITCHES;
  const modules = useMemo(() => seenConfig(rawModules, claims.sa), [rawModules, claims.sa]);
  const rawShared = headOffice.data ?? NO_STATES;
  const shared = useMemo(() => seenSwitches(rawShared, claims.sa), [rawShared, claims.sa]);
  // A read that failed counts as in: every module then has its standard state, and the server still refuses.
  const modulesLoading = (!!org && (switches.loading || (switches.data?.orgId !== org.id && !switches.error))) || headOffice.loading;
  const branchId = branch?.id ?? null;
  const moduleState = useCallback((key: ModuleKey) => workingState(modules, shared, key, branchId), [modules, shared, branchId]);
  const reloadSwitches = switches.reload;
  const reloadShared = headOffice.reload;
  const reloadModules = useCallback(() => {
    reloadSwitches();
    reloadShared();
  }, [reloadSwitches, reloadShared]);
  // One value for as long as nothing in it changes: every page and the menu read this context, and a new object on
  // each render here would draw them all again.
  const branchesLoading = org ? branches.loading || (!mine && !failed) : orgs.loading;
  const value = useMemo<Workspace>(
    () => ({
      orgs: list,
      orgsLoading: orgs.loading,
      orgsError: orgs.error,
      reloadOrgs: orgs.reload,
      org,
      setOrgId,
      branches: branchList,
      // True until the resolved organization's own branches are in (or their read failed): never false in between.
      branchesLoading,
      branchesError: failed,
      reloadBranches: branches.reload,
      branchName,
      myBranches,
      branch,
      setBranchId,
      seesAllBranches,
      allBranches,
      setAllBranches,
      modules,
      modulesLoading,
      reloadModules,
      moduleState,
    }),
    [
      list,
      orgs.loading,
      orgs.error,
      orgs.reload,
      org,
      setOrgId,
      branchList,
      branchesLoading,
      failed,
      branches.reload,
      branchName,
      myBranches,
      branch,
      setBranchId,
      seesAllBranches,
      allBranches,
      setAllBranches,
      modules,
      modulesLoading,
      reloadModules,
      moduleState,
    ],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): Workspace {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside <WorkspaceProvider>');
  return ctx;
}
