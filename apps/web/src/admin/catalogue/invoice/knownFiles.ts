// Which files were put on the Receive books list before, so that the same invoice is not counted twice unnoticed: those
// on the list now, and those books were received from at this branch, on this computer (a fingerprint of the file and
// the day, never its name or what is in it).
import { useRef } from 'react';

import { todayIST } from '../../../shared/dates';
import { remember } from '../../../shared/remember';

const KEPT = 200;
type Received = [print: string, day: string];
const isList = (v: unknown): v is Received[] => Array.isArray(v) && v.every((x) => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string');

export interface KnownFile {
  /** On the list now. */
  onList: boolean;
  /** The day books were last received from it (YYYY-MM-DD). */
  received: string | null;
}

export function useKnownFiles(orgId: string, branchId: string) {
  const onList = useRef(new Set<string>());
  const key = remember.key('receivedFiles', orgId, branchId);
  const load = () => remember.get<Received[]>(key, [], isList);
  return {
    of(prints: string[]): KnownFile {
      const received = new Map(load());
      const days = prints.flatMap((p) => received.get(p) ?? []).sort();
      return { onList: prints.some((p) => onList.current.has(p)), received: days[days.length - 1] ?? null };
    },
    /** Its books have been put on the list. */
    added: (prints: string[]) => prints.forEach((p) => onList.current.add(p)),
    /** Books on the list were received. */
    received() {
      if (!onList.current.size) return;
      const today = todayIST();
      const rest = load().filter(([p]) => !onList.current.has(p));
      remember.set(key, [...rest, ...[...onList.current].map((p): Received => [p, today])].slice(-KEPT));
    },
    /** The list was cleared. */
    cleared: () => onList.current.clear(),
  };
}

export type KnownFiles = ReturnType<typeof useKnownFiles>;
