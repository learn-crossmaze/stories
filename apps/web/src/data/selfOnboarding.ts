// Self-onboarding: what a staff member still has to fill in or upload
// themselves (personal details, bank account, required documents), worked out
// from their own records (functions/src/hr/employees.ts, docs/HRMS.md §14).
import { doc, getDoc } from 'firebase/firestore';

import { todayIST } from '../shared/dates';
import { day } from '../shared/format';
import { ht } from '../strings/hr';
import { command } from './api';
import { db } from './common';
import { type DetailLevel, ID_DETAILS, type IdDetail, loadControl } from './control';
import { type Employee, forgetMyEmployee, getPrivateProfile, idTail, myEmployee, type PrivateProfile } from './hr';
import { employeeDocuments, listDocumentTypes } from './hrDocuments';
import { acceptanceOf, myOffers, type OfferLetter } from './offers';

export const PROFILE_FIELDS = [
  'dob',
  'gender',
  'bloodGroup',
  'personalEmail',
  'personalPhone',
  'currentAddress',
  'permanentAddress',
  'emergency',
  'pan',
  'aadhaar',
  'uan',
  'esiNumber',
  'bank',
  'photo',
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export const DEFAULT_REQUIRED_FIELDS: ProfileField[] = ['dob', 'gender', 'personalPhone', 'currentAddress', 'permanentAddress', 'emergency', 'pan', 'aadhaar', 'bank', 'photo'];

export const FIELD_LABELS: Record<ProfileField, string> = {
  dob: 'Date of birth',
  gender: 'Gender',
  bloodGroup: 'Blood group',
  personalEmail: 'Personal email',
  personalPhone: 'Personal phone',
  currentAddress: 'Current address',
  permanentAddress: 'Permanent address',
  emergency: 'Emergency contact',
  pan: 'PAN',
  aadhaar: 'Aadhaar number',
  uan: 'UAN (PF)',
  esiNumber: 'ESI number',
  bank: 'Salary bank account',
  photo: 'Profile picture',
};

/** Everyone still working here fills in their details (not once they are leaving). */
export const needsSelfOnboarding = (e: Pick<Employee, 'status' | 'uid'> | null) => !!e?.uid && ['DRAFT', 'ONBOARDING', 'ACTIVE', 'NOTICE_PERIOD'].includes(e.status);

/** The personal details HR made mandatory (config/hr), or the defaults. */
export async function requiredFields(orgId: string): Promise<ProfileField[]> {
  const snap = await getDoc(doc(db(), `orgs/${orgId}/config/hr`));
  const own = snap.data()?.selfOnboardingFields as ProfileField[] | undefined;
  return own ?? DEFAULT_REQUIRED_FIELDS;
}

/**
 * The details needed of everyone (Complete my profile, the missing-details list): HR's list for the personal details,
 * and Master Control → Staff details for the ID, bank and pay details (Aadhaar, PAN, bank account, UAN, ESI), which
 * decides those alone: _Needed_ ones are needed, _Optional_ and _Not collected_ ones are not (review 2026-12-24).
 */
export function withIdDetails(fields: readonly ProfileField[], idDetails: Record<IdDetail, DetailLevel>): ProfileField[] {
  const isId = (f: ProfileField) => (ID_DETAILS as readonly string[]).includes(f);
  return PROFILE_FIELDS.filter((f) => (isId(f) ? idDetails[f as IdDetail] === 'REQUIRED' : fields.includes(f)));
}

/** HR's list with the Staff details settings applied (withIdDetails). */
export async function neededFields(orgId: string): Promise<ProfileField[]> {
  const [fields, control] = await Promise.all([requiredFields(orgId), loadControl(orgId)]);
  return withIdDetails(fields, control.idDetails);
}

export const saveRequiredFields = (orgId: string, fields: ProfileField[]) => command('hr-setSelfOnboarding', { orgId, requiredFields: fields });

export const hasField = (p: PrivateProfile, f: ProfileField, e?: Pick<Employee, 'photoUrl'>) =>
  f === 'photo'
    ? !!e?.photoUrl
    : f === 'emergency'
      ? !!(p.emergencyName && p.emergencyPhone)
      : f === 'bank'
        ? !!p.bank?.last4
        : f === 'aadhaar'
          ? !!p.aadhaarLast4
          : f === 'pan' || f === 'uan' || f === 'esiNumber'
            ? // Only the last four are in the profile; the full numbers are kept apart (docs/HRMS.md §6).
              !!idTail(p, f)
            : !!(p as Record<string, unknown>)[f];

export interface OnboardingItem {
  key: string;
  label: string;
  kind: 'field' | 'document' | 'offer';
  done: boolean;
  /** e.g. "Awaiting verification" or why HR rejected it. */
  note: string | null;
}

export interface OnboardingStatus {
  employee: Employee;
  profile: PrivateProfile;
  required: ProfileField[];
  items: OnboardingItem[];
  missing: OnboardingItem[];
  done: number;
  total: number;
}

/** The signed-in person's own record and what is still missing from it (null: nothing for them to fill in here). */
export interface OnboardingState {
  employee: Employee | null;
  status: OnboardingStatus | null;
}

/**
 * The signed-in person's self-onboarding: each mandatory detail and each
 * required document they can upload themselves. A document counts once it is
 * uploaded (awaiting verification or verified); a rejected or expired one has
 * to be uploaded again. The record comes back also when there is nothing for
 * them to do here (someone leaving still opens My profile). The shell reads
 * this once and shares it (admin/people/OnboardingReminder.tsx).
 */
export async function myOnboardingState(orgId: string, uid: string): Promise<OnboardingState> {
  const employee = await myEmployee(orgId, uid);
  if (!needsSelfOnboarding(employee)) return { employee, status: null };
  const [profile, required, types, docs, offers] = await Promise.all([
    getPrivateProfile(orgId, employee!.id),
    neededFields(orgId),
    listDocumentTypes(orgId),
    employeeDocuments(orgId, employee!.id, uid),
    employee!.status === 'DRAFT' || employee!.status === 'ONBOARDING' ? myOffers(orgId, uid) : Promise.resolve([]),
  ]);
  const offer = offerItem(offers);
  const items: OnboardingItem[] = [
    ...(offer ? [offer] : []),
    ...PROFILE_FIELDS.filter((f) => required.includes(f)).map((f): OnboardingItem => ({
      key: f,
      label: FIELD_LABELS[f],
      kind: 'field',
      done: hasField(profile, f, employee!),
      note: null,
    })),
  ];
  for (const type of types.filter((t) => t.status === 'ACTIVE' && t.required && t.selfUpload)) {
    // Newest first: the latest upload of this type decides.
    const latest = docs.find((d) => d.typeId === type.id && d.status !== 'REMOVED' && d.status !== 'SUPERSEDED');
    const done = latest?.status === 'VERIFIED' || latest?.status === 'PENDING';
    items.push({
      key: `doc:${type.id}`,
      label: type.name,
      kind: 'document',
      done,
      note:
        latest?.status === 'PENDING'
          ? 'Awaiting verification'
          : latest?.status === 'REJECTED'
            ? `Rejected${latest.rejectReason ? `: ${latest.rejectReason}` : ''}. Upload it again.`
            : latest?.status === 'EXPIRED'
              ? 'Expired. Upload a current copy.'
              : null,
    });
  }
  const missing = items.filter((i) => !i.done);
  return { employee, status: { employee: employee!, profile, required, items, missing, done: items.length - missing.length, total: items.length } };
}

/**
 * While joining, the released offer letter waits for the person's answer (docs/HRMS.md §12): accepting it is one of
 * the items, done once accepted. A declined offer, or one whose date has passed, is HR's to settle, not an item.
 */
function offerItem(offers: OfferLetter[]): OnboardingItem | null {
  const offer = offers.find((o) => o.status === 'RELEASED');
  const answer = offer && acceptanceOf(offer);
  if (!offer || !answer) return null;
  if (answer === 'ACCEPTED') return { key: 'offer', label: ht.obOfferItem, kind: 'offer', done: true, note: null };
  if (answer !== 'WAITING' || (offer.acceptBy && offer.acceptBy < todayIST())) return null;
  return { key: 'offer', label: ht.obOfferItem, kind: 'offer', done: false, note: offer.acceptBy ? ht.obOfferBy(day(offer.acceptBy)) : null };
}

/** Only what is missing; null when there is nothing for the person to do here. */
export const myOnboarding = (orgId: string, uid: string): Promise<OnboardingStatus | null> => myOnboardingState(orgId, uid).then((s) => s.status);

/** Tells the reminder and banner to look again after something was saved or uploaded. */
export const ONBOARDING_CHANGED = 'stories:onboarding-changed';
export const onboardingChanged = () => {
  // The person's own record may have changed too: whoever reads next must not get the one kept from before.
  forgetMyEmployee();
  window.dispatchEvent(new Event(ONBOARDING_CHANGED));
};
