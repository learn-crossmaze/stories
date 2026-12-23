// The list addresses from before Purchases & payments (D111): expenses, bills due, purchase orders, vendors and vendor
// bills now open a tab of the one page. Small on purpose: the console's route table loads it with itself.
import { Navigate, useLocation } from 'react-router';

import { paths } from '../../paths';

/**
 * Opens a tab of Purchases & payments, keeping what the old link asked (`?new=1` and the bill's details from an upkeep
 * task, `?branch=` from a reminder), so old links and bookmarks still work.
 */
export function MovedTo({ tab, show }: { tab: string; show?: string }) {
  const { search } = useLocation();
  const q = new URLSearchParams(search);
  q.set('tab', tab);
  if (show) q.set('show', show);
  return <Navigate to={`${paths.adminFinance}?${q.toString()}`} replace />;
}
