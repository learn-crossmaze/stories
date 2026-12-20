import { useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { command } from '../../data/api';
import { type MemberNote, memberNotes, NOTE_EDIT_MINUTES } from '../../data/members';
import { day, when } from '../../shared/format';
import { ErrorState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { lt } from '../../strings/library';
import { Dialog, DialogActions, FormError, TextArea, useSubmit } from '../components/Dialog';

/** Whether the author may still change their note: theirs, and written in the last NOTE_EDIT_MINUTES (the server decides). */
function stillOpen(n: MemberNote, uid: string | undefined, now: number) {
  return n.authorUid === uid && !!n.at && now - n.at.toMillis() < NOTE_EDIT_MINUTES * 60_000;
}

type Editing = { kind: 'add' } | { kind: 'correct'; note: MemberNote } | { kind: 'edit'; note: MemberNote } | { kind: 'remove'; note: MemberNote };

/**
 * Notes on the member's record, newest first: anyone who may see the member adds one; the author may change or remove
 * it for 15 minutes; after that, a correction puts it right (docs/LIBRARY.md, Notes).
 */
export function MemberNotes({ orgId, memberId }: { orgId: string; memberId: string }) {
  const { user } = useAuth();
  const notes = useAsync(() => memberNotes(orgId, memberId), [orgId, memberId]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const now = Date.now();
  const byId = new Map((notes.data ?? []).map((n) => [n.id, n]));
  return (
    <section className="section">
      <div className="page-header-row">
        <h2>{lt.notesTitle}</h2>
        <button type="button" className="btn btn-outlined" onClick={() => setEditing({ kind: 'add' })}>
          {lt.noteAdd}
        </button>
      </div>
      {notes.loading ? (
        <SkeletonRows rows={2} />
      ) : notes.error && !notes.data ? (
        <ErrorState message={notes.error} onRetry={notes.reload} />
      ) : !notes.data?.length ? (
        <p className="muted">{lt.notesEmpty}</p>
      ) : (
        <ul className="plain-list note-list">
          {notes.data.map((n) => (
            <li key={n.id}>
              <div>
                {n.corrects && <p className="muted small">{lt.noteCorrects(n.corrects.authorName ?? lt.noteSomeone, day(n.corrects.at ?? byId.get(n.corrects.noteId)?.at))}</p>}
                <p className="note-text">{n.text}</p>
                <p className="muted small">
                  {lt.noteSigned(n.authorName, when(n.at))}
                  {n.editedAt && ` · ${lt.noteChanged}`}
                </p>
              </div>
              <div className="cell-actions">
                {stillOpen(n, user?.uid, now) ? (
                  <>
                    <button type="button" className="btn btn-text" onClick={() => setEditing({ kind: 'edit', note: n })}>
                      {lt.noteEdit}
                    </button>
                    <button type="button" className="btn btn-text" onClick={() => setEditing({ kind: 'remove', note: n })}>
                      {lt.noteRemove}
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-text" onClick={() => setEditing({ kind: 'correct', note: n })}>
                    {lt.noteCorrect}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <NoteDialog
          orgId={orgId}
          memberId={memberId}
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            notes.reload();
          }}
        />
      )}
    </section>
  );
}

function NoteDialog({ orgId, memberId, editing, onClose, onSaved }: { orgId: string; memberId: string; editing: Editing; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(editing.kind === 'edit' ? editing.note.text : '');
  const [touched, setTouched] = useState(false);
  const removing = editing.kind === 'remove';
  const invalid = !removing && text.trim().length < 2;
  const { busy, error, submit } = useSubmit(async () => {
    setTouched(true);
    if (invalid) return;
    if (editing.kind === 'remove') await command('members-removeNote', { orgId, memberId, noteId: editing.note.id });
    else if (editing.kind === 'edit') await command('members-editNote', { orgId, memberId, noteId: editing.note.id, text: text.trim() });
    else await command('members-addNote', { orgId, memberId, text: text.trim(), ...(editing.kind === 'correct' ? { corrects: editing.note.id } : {}) });
    onSaved();
  });
  const title = { add: lt.noteAdd, correct: lt.noteCorrect, edit: lt.noteEdit, remove: lt.noteRemoveTitle }[editing.kind];
  return (
    <Dialog title={title} onClose={onClose} narrow busy={busy}>
      <form onSubmit={submit} noValidate>
        {editing.kind !== 'add' && <blockquote className="note-quote">{editing.note.text}</blockquote>}
        {removing ? (
          <p className="muted">{lt.noteRemoveBody}</p>
        ) : (
          <TextArea
            label={editing.kind === 'correct' ? lt.noteCorrectionLabel : lt.noteLabel}
            hint={lt.noteHint}
            value={text}
            onChange={setText}
            rows={4}
            error={touched && invalid ? lt.noteRequired : undefined}
          />
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={removing ? lt.noteRemove : lt.noteSave} onCancel={onClose} danger={removing} />
      </form>
    </Dialog>
  );
}
