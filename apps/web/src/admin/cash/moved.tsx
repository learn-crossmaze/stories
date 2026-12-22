// The addresses from when Cash at branch was called the cash book (D130): `/ops/cash` and `/ops/cash-reports` open the
// new pages. Small on purpose: the console's route table loads it with itself.
import { Navigate, useLocation } from 'react-router';

/** Opens `to`, keeping what the old link asked (`?tab=`, `?day=`, `?branch=` from a notice), so old links still work. */
export function CashMoved({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={`${to}${search}${hash}`} replace />;
}
