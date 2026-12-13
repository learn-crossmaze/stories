import { useOnline } from '../../shared/useOnline';
import { t } from '../../strings';

/**
 * Says so while the computer has no connection: at the counter, a scan or a search would otherwise seem to find
 * nothing. Nothing shows while connected.
 */
export function OfflineBanner() {
  const online = useOnline();
  if (online) return null;
  return (
    <p className="notice notice-warn" role="status">
      {t.offlineBanner}
    </p>
  );
}
