import { useEffect, useRef, useState } from 'react';

import { t } from '../strings';
import { type AskRequest, setAskHost } from './askHost';
import { Dialog } from './Dialog';

export { confirmAsk, type ConfirmOptions } from './askHost';

/**
 * Draws the questions asked with `confirmAsk` (askHost.ts), each in a Dialog: labelled by its question, Escape and
 * the close button answer no, Tab stays inside, and focus goes back where it was. A question asked while another is
 * open goes on top of it. Mounted once by each shell; a question still open when the page changes (`resetKey`), or
 * when the host goes, is answered no.
 */
export function AskHost({ resetKey }: { resetKey?: string }) {
  const [asked, setAsked] = useState<{ id: number; request: AskRequest }[]>([]);
  const next = useRef(0);
  const open = useRef(asked);
  open.current = asked;
  useEffect(() => {
    setAskHost((request) => setAsked((list) => [...list, { id: ++next.current, request }]));
    return () => {
      setAskHost(null);
      open.current.forEach(({ request }) => request.answer(false));
    };
  }, []);
  // Another page: what was asked for the page left behind no longer applies.
  const shownFor = useRef(resetKey);
  useEffect(() => {
    if (shownFor.current === resetKey) return;
    shownFor.current = resetKey;
    open.current.forEach(({ request }) => request.answer(false));
    setAsked([]);
  }, [resetKey]);

  const finish = (id: number, yes: boolean) => {
    const item = open.current.find((x) => x.id === id);
    if (!item) return;
    item.request.answer(yes);
    setAsked((list) => list.filter((x) => x.id !== id));
  };
  return (
    <>
      {asked.map(({ id, request }) => (
        <ConfirmBox key={id} request={request} onAnswer={(yes) => finish(id, yes)} />
      ))}
    </>
  );
}

function ConfirmBox({ request, onAnswer }: { request: AskRequest; onAnswer: (yes: boolean) => void }) {
  const { title, message, confirmLabel, cancelLabel, danger } = request.options;
  return (
    <Dialog title={title || t.askTitle} onClose={() => onAnswer(false)} narrow>
      {message && <p className="pre-wrap">{message}</p>}
      <div className="dialog-actions">
        {/* A question whose yes loses something starts on no, so Enter alone never throws anything away. */}
        <button type="button" className="btn btn-outlined btn-secondary" onClick={() => onAnswer(false)} data-autofocus={danger ? true : undefined}>
          {cancelLabel ?? t.cancel}
        </button>
        <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-filled'}`} onClick={() => onAnswer(true)} data-autofocus={danger ? undefined : true}>
          {confirmLabel ?? t.askYes}
        </button>
      </div>
    </Dialog>
  );
}
