import { collection, collectionGroup, doc, type DocumentSnapshot, getDoc, getDocs, limit, orderBy, query, type QueryConstraint, startAfter, where } from 'firebase/firestore';

import type { Permission, Role } from '../generated/rbac';
import { scoped, toDate } from './common';
import type { DeliverySettings } from './delivery';
import { services } from './services';
import type { WhatsAppSettings } from './whatsapp';

export type OrgType = 'CORPORATE' | 'FRANCHISE';
export type Weekday = 'MON' | 'TUE' | 'WED' | 'THU' | 'FRI' | 'SAT' | 'SUN';

/**
 * The organization's own look (Master Control → Branding): shown in the console's menu and accent, the member area's
 * header, ID cards and the letterhead of payslips and letters. Each part is null until set.
 */
export interface Branding {
  shortName: string | null;
  /** '#rrggbb'. */
  color: string | null;
  logoUrl: string | null;
}

export const NO_BRANDING: Branding = { shortName: null, color: null, logoUrl: null };

export interface Org {
  id: string;
  name: string;
  type: OrgType;
  status: 'ACTIVE' | 'SUSPENDED';
  /** Head-office numbering (staff without a branch): employee ID pattern and the code {BRANCH} stands for. */
  numbering?: { employee?: string | null } | null;
  headOfficeCode?: string | null;
  branding?: Partial<Branding> | null;
  /** When it was made (a Firestore Timestamp; absent on organizations made before this was kept). */
  createdAt?: unknown;
}

/** An organization's branding with every part present (null where not set). */
export const brandingOf = (org: Pick<Org, 'branding'> | null | undefined): Branding => ({
  shortName: org?.branding?.shortName || null,
  color: org?.branding?.color || null,
  logoUrl: org?.branding?.logoUrl || null,
});

export interface Address {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
}

export interface Branch {
  id: string;
  code: string;
  name: string;
  type: 'COMPANY_OWNED' | 'FRANCHISE';
  status: 'ACTIVE' | 'ARCHIVED';
  address: Address;
  contact: { phone: string; email: string };
  operatingHours: { day: Weekday; open: string; close: string }[];
  weeklyOffs: Weekday[];
  /** The state the branch is in (shared/states.ts): its staff pay that state's professional tax. */
  stateCode?: string | null;
  /** Set once the member list fields were filled for this branch's older members. */
  memberListIndexedAt?: unknown;
  /** Numbering pattern overrides for codes created at this branch. */
  numbering?: Partial<Record<'copy' | 'member' | 'location' | 'employee', string>>;
  /** Online payment gateway (secrets are never stored here). */
  payments?: {
    razorpay?: { enabled: boolean; keyId: string; mode: 'test' | 'live'; notifySms: boolean; notifyEmail: boolean; hasWebhookSecret: boolean };
  };
  /** The WhatsApp connection, once saved under Settings → WhatsApp (the token and app secret are never stored here). */
  whatsapp?: WhatsAppSettings;
  /** Home delivery, once saved under Settings → Delivery (courier API keys are never stored here). */
  delivery?: DeliverySettings;
  /** Where its staff check in on their phones (Attendance → Check-in places; docs/HRMS.md §8). */
  checkInArea?: { lat: number; lng: number; radiusM: number } | null;
  /** A Google Maps link to the branch, pasted by whoever set it up ('' or absent: none). */
  mapUrl?: string;
}

/** The branch's address on one line. */
export const addressLine = (a: Address) => [a.line1, a.line2, a.city, a.postalCode].filter((x) => x?.trim()).join(', ');

/**
 * Where the branch's Map link goes: the link saved for it, else its check-in place, else a search for its address.
 */
export const branchMapLink = (b: Pick<Branch, 'mapUrl' | 'checkInArea' | 'address'>) =>
  b.mapUrl ? b.mapUrl : `https://www.google.com/maps/search/?api=1&query=${b.checkInArea ? `${b.checkInArea.lat},${b.checkInArea.lng}` : encodeURIComponent(addressLine(b.address))}`;

/**
 * A link copied from Google Maps (as the server checks it, functions/src/organization/branches.ts `isMapsLink`): an
 * https link to maps.app.goo.gl, g.page, goo.gl/maps or Google's /maps pages.
 */
export function isMapsLink(link: string): boolean {
  let u: URL;
  try {
    u = new URL(link);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl' || host === 'g.page') return true;
  if (host === 'goo.gl') return u.pathname.startsWith('/maps');
  // Google's own hosts only: google.com, google.co.in, www./maps. in front; not google.anything-else.
  const bare = host.replace(/^(www|maps)\./, '');
  if (!bare.startsWith('google.')) return false;
  const tld = bare.slice('google.'.length).split('.');
  const googles = tld.length === 1 ? tld[0] === 'com' || tld[0].length === 2 : tld.length === 2 && (tld[0] === 'co' || tld[0] === 'com') && tld[1].length === 2;
  return googles && (host.startsWith('maps.') || u.pathname.startsWith('/maps'));
}

export interface Department {
  id: string;
  name: string;
  branchId: string | null;
  status: 'ACTIVE' | 'ARCHIVED';
}

export interface StaffMembership {
  uid: string;
  orgId: string;
  email: string | null;
  displayName: string | null;
  roles: Role[];
  /** Roles of the organization's own (Organisation → Roles), their names and what they give. */
  customRoles?: string[];
  customRoleNames?: string[];
  customPerms?: Permission[];
  branchIds: string[];
  status: 'ACTIVE' | 'REVOKED';
  employeeId?: string | null;
  /** What a deactivated access gave, for Reactivate (none on access taken away before D96). */
  lastAccess?: { roles?: Role[]; customRoles?: string[]; branchIds?: string[] } | null;
}

/**
 * One line of the audit log: who did what to which record, when, where and why. What changed (before and after) is
 * kept apart, for fewer readers (`getAuditDetails`); `hasDetails` says there is some.
 */
export interface AuditEntry {
  id: string;
  actorUid: string;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string;
  branchId: string | null;
  memberId?: string | null;
  hasDetails?: boolean;
  reason: string | null;
  at: Date | null;
}

/** What an audit entry changed. */
export interface AuditDetails {
  before: unknown;
  after: unknown;
}

const withId = <T>(snap: DocumentSnapshot) => ({ id: snap.id, ...snap.data() }) as T;

/** Super Admin: every organization. */
export async function listAllOrgs(): Promise<Org[]> {
  const snap = await getDocs(query(collection(services().db, 'orgs'), orderBy('name'), limit(200)));
  return snap.docs.map((d) => withId<Org>(d));
}

/** Organizations the user holds a role in (rules allow reading each). */
export async function getOrgs(ids: string[]): Promise<Org[]> {
  const snaps = await Promise.all(ids.map((id) => getDoc(doc(services().db, `orgs/${id}`))));
  return snaps.filter((s) => s.exists()).map((s) => withId<Org>(s));
}

export async function listBranches(orgId: string): Promise<Branch[]> {
  const snap = await getDocs(query(collection(services().db, `orgs/${orgId}/branches`), orderBy('code')));
  return snap.docs.map((d) => withId<Branch>(d));
}

export async function getBranch(orgId: string, branchId: string): Promise<Branch | null> {
  const snap = await getDoc(doc(services().db, `orgs/${orgId}/branches/${branchId}`));
  return snap.exists() ? withId<Branch>(snap) : null;
}

export async function listDepartments(orgId: string): Promise<Department[]> {
  const snap = await getDocs(query(collection(services().db, `orgs/${orgId}/departments`), orderBy('name')));
  return snap.docs.map((d) => withId<Department>(d));
}

/**
 * Staff with roles in an org. Branch-scoped viewers must filter to their own
 * branches — the security rules only allow that query shape.
 */
export async function listStaff(orgId: string, scope: string[] | 'ALL'): Promise<StaffMembership[]> {
  const filters: QueryConstraint[] = [where('orgId', '==', orgId)];
  filters.push(...scoped('branchIds', scope, 'array-contains-any'));
  const snap = await getDocs(query(collectionGroup(services().db, 'memberships'), ...filters, limit(300)));
  return snap.docs.map((d) => d.data() as StaffMembership).sort((a, b) => (a.displayName ?? a.email ?? '').localeCompare(b.displayName ?? b.email ?? ''));
}

/**
 * One person's roles in an org: null when they have none there, or none the viewer may see. The rules decide
 * from the membership's own fields, so a missing one is refused rather than "not found": both read as null.
 */
export async function getStaffMember(orgId: string, uid: string): Promise<StaffMembership | null> {
  try {
    const snap = await getDoc(doc(services().db, `users/${uid}/memberships/${orgId}`));
    return snap.exists() ? (snap.data() as StaffMembership) : null;
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code === 'permission-denied') return null;
    throw e;
  }
}

export const AUDIT_PAGE_SIZE = 25;

/**
 * One page of the audit log, newest first. Branch-scoped readers pass their branches (the rules refuse them a
 * read without that filter); to show one branch, pass a scope of that branch alone. `entityId` keeps only the
 * entries saved against one record. No other filter has an index.
 */
export async function listAudit(orgId: string, scope: string[] | 'ALL', after?: DocumentSnapshot, only: { entityId?: string } = {}): Promise<{ entries: AuditEntry[]; cursor?: DocumentSnapshot }> {
  const filters: QueryConstraint[] = [];
  if (only.entityId) filters.push(where('entityId', '==', only.entityId));
  filters.push(...scoped('branchId', scope));
  filters.push(orderBy('at', 'desc'), limit(AUDIT_PAGE_SIZE));
  if (after) filters.push(startAfter(after));
  const snap = await getDocs(query(collection(services().db, `orgs/${orgId}/auditLogs`), ...filters));
  const entries = snap.docs.map((d) => {
    const data = d.data();
    return { ...data, id: d.id, at: toDate(data.at) } as AuditEntry;
  });
  return { entries, cursor: snap.docs.length === AUDIT_PAGE_SIZE ? snap.docs[snap.docs.length - 1] : undefined };
}

/**
 * A member's audit trail, newest first: entries tagged with the member, plus
 * older entries recorded against the member itself (before tagging existed).
 */
export async function memberAudit(orgId: string, memberId: string, scope: string[] | 'ALL'): Promise<AuditEntry[]> {
  const col = collection(services().db, `orgs/${orgId}/auditLogs`);
  const branch = scoped('branchId', scope);
  const [tagged, direct] = await Promise.all((['memberId', 'entityId'] as const).map((field) => getDocs(query(col, where(field, '==', memberId), ...branch, orderBy('at', 'desc'), limit(100)))));
  const byId = new Map<string, AuditEntry>();
  for (const d of [...tagged.docs, ...direct.docs]) {
    const data = d.data();
    byId.set(d.id, { ...data, id: d.id, at: toDate(data.at) } as AuditEntry);
  }
  return [...byId.values()].sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0)).slice(0, 100);
}

/**
 * What one audit entry changed, read when someone opens it. It holds the record's private values, so the rules give it
 * only to those who may also open that kind of record at the entry's branch (a salary to salary viewers, a member's
 * details to those who see members): null when they refuse.
 */
export async function getAuditDetails(orgId: string, auditId: string): Promise<AuditDetails | null> {
  try {
    const snap = await getDoc(doc(services().db, `orgs/${orgId}/auditDetails/${auditId}`));
    return snap.exists() ? { before: snap.get('before') ?? null, after: snap.get('after') ?? null } : null;
  } catch (e) {
    if ((e as { code?: unknown } | null)?.code === 'permission-denied') return null;
    throw e;
  }
}

/** The names of the roles of the organization's own that you hold there (your membership; the token holds only codes). */
export async function myOwnRoleNames(uid: string, orgId: string): Promise<string[]> {
  const snap = await getDoc(doc(services().db, `users/${uid}/memberships/${orgId}`));
  return snap.get('status') === 'ACTIVE' ? ((snap.get('customRoleNames') as string[] | undefined) ?? []) : [];
}
