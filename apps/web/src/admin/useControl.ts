import { useEffect, useState } from 'react';

import { type Control, loadControl, STANDARD_CONTROL } from '../data/control';
import { useWorkspace } from './Workspace';

/**
 * The organisation's Master Control settings (data/control.ts): the standard ones until its document is read, once
 * while the console is open. Lists and limits only shape what a screen offers; the server checks every choice again.
 */
export function useControl(): Control {
  const { org } = useWorkspace();
  const orgId = org?.id ?? null;
  const [control, setControl] = useState<{ orgId: string | null; value: Control }>({ orgId: null, value: STANDARD_CONTROL });
  useEffect(() => {
    if (!orgId) return;
    let live = true;
    loadControl(orgId).then(
      (value) => live && setControl({ orgId, value }),
      () => undefined, // Unread (offline, say): the standard lists, and the server still decides.
    );
    return () => {
      live = false;
    };
  }, [orgId]);
  return control.orgId === orgId ? control.value : STANDARD_CONTROL;
}
