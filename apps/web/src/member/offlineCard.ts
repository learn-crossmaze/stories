import { currentTerm, type Membership } from '../data/me';
import type { IdCardInfo } from '../shared/IdCard';

// The library ID card, kept on this device so Profile can still show it offline (at the desk with no signal).
// Only what the printed card shows is kept: no date of birth, phone, email, address or Aadhaar. It belongs to the
// signed-in account, and signing out removes it.

const KEY = 'stories.member.idCards';

export interface SavedCard extends IdCardInfo {
  memberId: string;
}
interface Saved {
  uid: string;
  savedAt: string;
  cards: SavedCard[];
}

/** What the library ID card shows for a membership. */
export const cardInfo = (m: Membership): SavedCard => ({
  memberId: m.memberId,
  orgName: m.orgName,
  branchName: m.branch.name,
  branchPhone: m.branch.phone || null,
  fullName: m.member.fullName,
  code: m.member.code,
  validUntil: currentTerm(m) ? m.member.renewalDueAt : null,
  guardianName: m.member.guardian?.name ?? null,
  brand: m.branding ?? null,
});

export function saveCards(uid: string, cards: SavedCard[]) {
  const saved: Saved = {
    uid,
    savedAt: new Date().toISOString(),
    cards: cards.map(({ memberId, orgName, branchName, branchPhone, fullName, code, validUntil, guardianName, brand }) => ({
      memberId,
      orgName,
      branchName,
      branchPhone: branchPhone ?? null,
      fullName,
      code,
      validUntil: validUntil ?? null,
      guardianName: guardianName ?? null,
      // The organization's look only (logo address, colour, short name), so the saved card looks like the live one.
      brand: brand ? { shortName: brand.shortName ?? null, color: brand.color ?? null, logoUrl: brand.logoUrl ?? null } : null,
    })),
  };
  try {
    localStorage.setItem(KEY, JSON.stringify(saved));
  } catch {
    // Storage full or blocked (private window): the card just isn't available offline.
  }
}

/** The cards saved for this account, if any. */
export function loadCards(uid: string): { savedAt: string; cards: SavedCard[] } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (!saved || saved.uid !== uid || !Array.isArray(saved.cards) || !saved.cards.length) return null;
    return { savedAt: saved.savedAt, cards: saved.cards };
  } catch {
    return null;
  }
}

export function clearCards() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing kept */
  }
}
