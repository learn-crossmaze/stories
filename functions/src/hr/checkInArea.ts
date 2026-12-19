/**
 * Checking in only at the branch (docs/HRMS.md §8, "Where staff check in"; docs/DECISIONS.md D60): the arithmetic,
 * kept free of Firestore so it can be unit tested. A branch's area is a point and a radius in metres; a phone sends
 * where it is and how sure it is of that (its accuracy, in metres).
 */

/** A branch's check-in area: where it is and how far from that point a phone may be. */
export interface CheckInArea {
  lat: number;
  lng: number;
  radiusM: number;
}

/** Where a phone says it is, and how many metres it may be off by. */
export interface Position {
  lat: number;
  lng: number;
  accuracy: number;
}

/** The smallest and largest radius a branch may set: a phone indoors is often 20–50 m off; a few km is no fence at all. */
export const MIN_RADIUS_M = 25;
export const MAX_RADIUS_M = 2000;
/** The radius offered when a manager first sets the area. */
export const DEFAULT_RADIUS_M = 150;

/** Metres between two points on the earth (haversine), rounded to the metre. */
export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

export interface AreaVerdict {
  inside: boolean;
  /** How far the phone said it was from the branch's point. */
  distanceM: number;
  /** The slack the phone's accuracy was given: never more than the radius itself. */
  slackM: number;
  /** The phone was less sure of where it was than the branch's whole radius. */
  vague: boolean;
}

/**
 * Whether a phone is at the branch. A phone is allowed for its accuracy: it counts as inside when it is within the
 * radius plus its accuracy. The accuracy counts for at most the radius itself, so a phone that says it may be
 * kilometres off (or claims so) is not let in from kilometres away: an accuracy larger than the radius only ever
 * doubles the radius.
 */
export function judgeArea(area: CheckInArea, position: Position): AreaVerdict {
  const distanceM = metresBetween(area, position);
  const accuracy = Number.isFinite(position.accuracy) && position.accuracy > 0 ? position.accuracy : 0;
  const slackM = Math.min(accuracy, area.radiusM);
  return { inside: distanceM <= area.radiusM + slackM, distanceM, slackM, vague: accuracy > area.radiusM };
}

/** A branch's stored area, if it has a usable one. */
export function areaOf(value: unknown): CheckInArea | null {
  const a = value as Partial<CheckInArea> | null | undefined;
  if (!a || typeof a.lat !== 'number' || typeof a.lng !== 'number' || typeof a.radiusM !== 'number') return null;
  if (!Number.isFinite(a.lat) || !Number.isFinite(a.lng) || a.radiusM <= 0) return null;
  return { lat: a.lat, lng: a.lng, radiusM: a.radiusM };
}

/** "420 m" or "2.3 km", for the plain reason a refused check-in gives. */
export const distanceText = (m: number) => (m < 1000 ? `${m} m` : `${(Math.round(m / 100) / 10).toString()} km`);

/** Why a phone outside the area was refused, in plain words. */
export function outsideMessage(branchName: string, verdict: AreaVerdict, radiusM: number, accuracyM: number, punch: 'IN' | 'OUT'): string {
  const what = punch === 'IN' ? 'Checking in' : 'Checking out';
  const where = `You're about ${distanceText(verdict.distanceM)} from ${branchName}. ${what} works within ${distanceText(radiusM)} of the branch.`;
  return verdict.vague
    ? `${where} Your phone only knows where it is to within about ${distanceText(Math.round(accuracyM))}: turn on precise location, step near a window and try again.`
    : `${where} Move closer and try again.`;
}
