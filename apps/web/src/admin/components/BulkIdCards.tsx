import { useState } from 'react';

import { MAX_CARDS, saveIdCards } from '../../shared/cardSheet';
import type { IdCardInfo } from '../../shared/IdCard';
import { rc } from '../../strings/records';
import { useAction } from './Dialog';

/**
 * ID cards in one PDF from a list page (members, employees): the cards of the rows chosen, or of everyone the list's
 * filters match. More than `MAX_CARDS` is refused in plain words before anything is drawn; rows that can't have a card
 * (not active) are left out and counted. What happened is said beside the menu (`BulkIdCardsNote`).
 */
export function useBulkIdCards() {
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, setError, run } = useAction();
  /** Draws and saves the cards; a drawing that fails (a phone short of memory) says so in plain words. */
  const draw = async (cards: IdCardInfo[], skipped: number, baseName: string) => {
    if (cards.length > MAX_CARDS) return setError(rc.idCardsTooMany(cards.length, MAX_CARDS));
    if (!cards.length) return setError(rc.idCardsNone);
    setNote(rc.idCardsMaking(cards.length));
    const file = `${baseName}.pdf`;
    try {
      await saveIdCards(cards, file);
    } catch (e) {
      console.error(e);
      setNote(null);
      return setError(rc.idCardFailed);
    }
    setNote([rc.idCardsDone(cards.length, file), skipped ? rc.idCardsSkipped(skipped) : ''].filter(Boolean).join(' '));
  };
  const start = (work: () => Promise<void>) => {
    setNote(null);
    setError(null);
    void run(work);
  };
  return {
    /** The cards of the rows chosen. */
    make: (cards: IdCardInfo[], skipped: number, baseName: string) => start(() => draw(cards, skipped, baseName)),
    /** The cards of a list read first (everyone listed): `over` when it holds more than one file may. */
    makeFrom: (read: () => Promise<{ cards: IdCardInfo[]; skipped: number; over: boolean }>, baseName: string) =>
      start(async () => {
        const { cards, skipped, over } = await read();
        if (over) return setError(rc.idCardsListTooLong(MAX_CARDS));
        await draw(cards, skipped, baseName);
      }),
    busy,
    note,
    error,
  };
}

/** What the last ID cards run did, or why not (announced to screen readers). */
export function BulkIdCardsNote({ state }: { state: { note: string | null; error: string | null } }) {
  return (
    <p className={state.error ? 'export-note form-error' : 'export-note'} role={state.error ? 'alert' : 'status'}>
      {state.error ?? state.note}
    </p>
  );
}
