// Profile → My letters and certificates: what the library issued to the member (docs/MEMBER_LETTERS.md §5), each
// one to download as a PDF. Server: functions/src/memberLetters/letters.ts (me-letters, me-letterPdf).
import { useState } from 'react';

import { errorText } from '../data/api';
import type { Membership } from '../data/me';
import { downloadMyLetter, myLetters } from '../data/memberLetters';
import { day } from '../shared/format';
import { SkeletonRows } from '../shared/ui';
import { useAsync } from '../shared/useAsync';
import { mt } from '../strings/member';

export const documentsOn = (m: Membership) => !!m.branch.modules?.memberLetters;

export function MyDocuments({ m }: { m: Membership }) {
  const list = useAsync(() => myLetters(m.orgId, m.memberId), [m.orgId, m.memberId]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Nothing issued yet: the section stays out of the way.
  if (!list.loading && !list.error && !list.data?.letters.length) return null;
  return (
    <section className="section" aria-labelledby="my-documents">
      <h2 id="my-documents">{mt.documentsTitle}</h2>
      <p className="muted">{mt.documentsIntro}</p>
      {list.loading && !list.data ? (
        <SkeletonRows rows={2} />
      ) : list.error ? (
        <p className="field-error small" role="alert">
          {list.error}
        </p>
      ) : (
        <ul className="plain-list">
          {list.data!.letters.map((l) => (
            <li key={l.id}>
              <span>
                {l.title} <span className="muted small">{day(l.issuedOn)}</span>
              </span>
              <button
                type="button"
                className="btn btn-text"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy(l.id);
                  setError(null);
                  try {
                    await downloadMyLetter(m.orgId, l.id);
                  } catch (e) {
                    setError(errorText(e));
                  } finally {
                    setBusy(null);
                  }
                }}
              >
                {busy === l.id ? mt.documentsDownloading : mt.documentsDownload}
                <span className="sr-only"> {l.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="field-error small" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
