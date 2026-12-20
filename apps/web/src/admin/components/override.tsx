import type { ReactNode } from 'react';

import { Badge } from '../../shared/ui';
import { ct } from '../../strings/control';

// Settings a branch may keep of its own (docs/DECISIONS.md D31; the pattern is LITMUS's Control.tsx): every value
// says where it comes from, and a branch's own can be dropped for the organization's. The server works with the same
// rule (functions/src/core/overrides.ts).

export type Source = 'branch' | 'org';

/** A branch's own value counts when it is set; otherwise the organization's does. */
export const sourceOf = (own: unknown): Source => (own === undefined || own === null ? 'org' : 'branch');

/** "Comes from: organisation" or "Comes from: this branch". */
export function SourceBadge({ from }: { from: Source }) {
  return (
    <Badge tone={from === 'branch' ? 'info' : 'muted'} className="source-badge">
      {from === 'branch' ? ct.fromBranch : ct.fromOrg}
    </Badge>
  );
}

/**
 * One setting in a branch's dialog: its badge; while it follows the organization, the organization's value and "Set
 * for this branch"; once the branch has its own, the field (`children`) and "Use organisation setting".
 */
export function OverrideField({
  label,
  own,
  orgText,
  onOwn,
  disabled,
  children,
}: {
  label: string;
  own: boolean;
  /** The organization's value, as words. */
  orgText: string;
  onOwn: (own: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <fieldset className="override">
      <legend>{label}</legend>
      <div className="override-head">
        <SourceBadge from={own ? 'branch' : 'org'} />
        <button type="button" className="btn btn-text" onClick={() => onOwn(!own)} disabled={disabled}>
          {own ? ct.useOrg : ct.setForBranch}
        </button>
      </div>
      {own ? children : <p className="muted override-org">{ct.orgValue(orgText)}</p>}
    </fieldset>
  );
}
