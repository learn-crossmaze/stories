import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';

import { useAuth } from '../auth/AuthContext';
import { type Membership, loadOverview, type Overview } from '../data/me';
import { type AsyncState, useAsync } from '../shared/useAsync';
import { cardInfo, saveCards } from './offlineCard';

interface MemberData {
  overview: AsyncState<Overview>;
  /** The membership being viewed (a guardian can switch to their child's). */
  current: Membership | null;
  select: (memberId: string) => void;
}

const Ctx = createContext<MemberData | null>(null);
/** The membership a guardian last switched to, for this browser tab. */
export const SELECTED_KEY = 'stories.member.selected';

/** Loads the signed-in person's memberships once for all member pages. */
export function MemberDataProvider({ children }: { children: ReactNode }) {
  const overview = useAsync(async () => loadOverview(), []);
  const uid = useAuth().user?.uid;
  // Each successful load keeps the ID cards on this device, for Profile to show offline.
  useEffect(() => {
    if (uid && overview.data?.memberships.length) saveCards(uid, overview.data.memberships.map(cardInfo));
  }, [uid, overview.data]);
  const [selected, setSelected] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(SELECTED_KEY);
    } catch {
      return null;
    }
  });
  const list = overview.data?.memberships ?? [];
  // The selection is kept even while it isn't in the list yet (a child just added appears after the reload).
  const current = list.find((m) => m.memberId === selected) ?? list[0] ?? null;
  const select = (memberId: string) => {
    setSelected(memberId);
    try {
      sessionStorage.setItem(SELECTED_KEY, memberId);
    } catch {
      /* not remembered */
    }
  };
  return <Ctx.Provider value={{ overview, current, select }}>{children}</Ctx.Provider>;
}

export function useMemberData(): MemberData {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useMemberData must be used inside <MemberDataProvider>');
  return ctx;
}
