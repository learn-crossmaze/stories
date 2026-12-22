import { useEffect, useState } from 'react';

import { type Control, loadControl, onControlSaved, STANDARD_CONTROL } from '../data/control';
import { useWorkspace } from './Workspace';

/** How long after a failed read (offline, or refused before the second sign-in step) it is tried again. */
export const CONTROL_RETRY_MS = 30_000;

/**
 * The organisation's Master Control settings (data/control.ts): the standard ones until its document is read, then
 * the organisation's, read again when a save in Master Control changes them (every open screen and the menu follow)
 * and, after a failed read, until one succeeds. Lists and limits only shape what a screen offers; the server checks
 * every choice again.
 */
export function useControl(): Control {
  const { org } = useWorkspace();
  const orgId = org?.id ?? null;
  const [control, setControl] = useState<{ orgId: string | null; value: Control }>({ orgId: null, value: STANDARD_CONTROL });
  // Bumped to read again: after a save here, or a while after a failed read.
  const [round, setRound] = useState(0);
  useEffect(() => (orgId ? onControlSaved((saved) => saved === orgId && setRound((r) => r + 1)) : undefined), [orgId]);
  useEffect(() => {
    if (!orgId) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    loadControl(orgId).then(
      (value) => live && setControl({ orgId, value }),
      // Unread: the standard lists meanwhile (the server still decides), and another try in a while.
      () => {
        if (live) retry = setTimeout(() => setRound((r) => r + 1), CONTROL_RETRY_MS);
      },
    );
    return () => {
      live = false;
      clearTimeout(retry);
    };
  }, [orgId, round]);
  return control.orgId === orgId ? control.value : STANDARD_CONTROL;
}
