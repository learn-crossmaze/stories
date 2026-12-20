import { useEffect, useState } from 'react';

import { type AuditDetails, type AuditEntry, getAuditDetails } from '../../data/org';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';

/**
 * What an entry changed, read the first time it is opened: most entries are never opened, and each read is one the
 * rules check on its own (the reader may see the line but not the details). Kept once read, so closing and opening it
 * again reads nothing.
 */
function Loaded({ orgId, auditId, onLoaded }: { orgId: string; auditId: string; onLoaded?: (details: AuditDetails) => void }) {
  const details = useAsync(() => getAuditDetails(orgId, auditId), [orgId, auditId]);
  const data = details.data;
  useEffect(() => {
    if (data) onLoaded?.(data);
  }, [data, onLoaded]);
  if (details.loading) return <p className="muted small">{t.auditDetailsLoading}</p>;
  if (details.error) {
    return (
      <p className="form-error" role="alert">
        {t.auditDetailsFailed}{' '}
        <button type="button" className="btn btn-text btn-inline" onClick={details.reload}>
          {t.retry}
        </button>
      </p>
    );
  }
  if (!data) return <p className="muted small">{t.auditDetailsHidden}</p>;
  return (
    <>
      {data.before != null && (
        <>
          <div className="small muted">{t.auditBefore}</div>
          <pre>{JSON.stringify(data.before, null, 2)}</pre>
        </>
      )}
      {data.after != null && (
        <>
          <div className="small muted">{t.auditAfter}</div>
          <pre>{JSON.stringify(data.after, null, 2)}</pre>
        </>
      )}
    </>
  );
}

/**
 * An audit entry's "Details": the reason given (with `withReason`) and what changed, read on opening. Those who may
 * not see that kind of record are told so instead (the rules refuse them the read). Nothing to show: nothing at all.
 */
export function AuditChanges({
  orgId,
  entry,
  withReason = true,
  summaryClassName,
  onLoaded,
}: {
  orgId: string;
  entry: AuditEntry;
  withReason?: boolean;
  summaryClassName?: string;
  /** Called with the details once read (the member's history words its line from them). */
  onLoaded?: (details: AuditDetails) => void;
}) {
  const [opened, setOpened] = useState(false);
  const reason = withReason ? entry.reason : null;
  if (!entry.hasDetails && !reason) return null;
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open) setOpened(true);
      }}
    >
      <summary className={summaryClassName}>{t.auditDetails}</summary>
      {reason && (
        <p>
          <strong>{t.reasonLabel}:</strong> {reason}
        </p>
      )}
      {entry.hasDetails && opened && <Loaded orgId={orgId} auditId={entry.id} onLoaded={onLoaded} />}
    </details>
  );
}
