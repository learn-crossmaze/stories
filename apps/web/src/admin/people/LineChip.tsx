// Who a waiting request is with (docs/HRMS.md §15): its manager decides it first, until the organization's hours pass;
// then everyone who may approve it. The server works this out from the time as well and refuses the others meanwhile.
import { useAuth } from '../../auth/AuthContext';
import { lineNow, type RequestLine } from '../../data/resignations';
import { when } from '../../shared/format';
import { Badge } from '../../shared/ui';
import { rz } from '../../strings/resignations';

export function LineChip({ line }: { line?: RequestLine | null }) {
  const { user } = useAuth();
  const now = lineNow(line);
  if (!now.withManager) return null;
  const until = when(now.until);
  return (
    <div title={rz.withManagerHint}>
      <Badge tone={now.managerUid === user?.uid ? 'warn' : 'info'}>{now.managerUid === user?.uid ? rz.withYou(until) : rz.withManager(now.managerName, until)}</Badge>
    </div>
  );
}
