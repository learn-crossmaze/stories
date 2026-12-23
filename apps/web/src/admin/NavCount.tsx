import { t } from '../strings';
import type { MenuCount } from './attention';

/**
 * "3 waiting for you", beside a page or on a closed group: amber when the oldest has waited more than 7 days, red after
 * 14, as in LITMUS (D94). The words are for screen readers and say how long, so the colour is never the only sign.
 */
export function NavCount({ c, className = 'nav-count' }: { c: MenuCount | undefined; className?: string }) {
  if (!c) return null;
  const late = c.level !== 'normal' && c.overdueDays !== null ? t.waitingLate(c.overdueDays) : '';
  return (
    <span className={`${className}${c.level === 'normal' ? '' : ` ${c.level}`}`}>
      <span aria-hidden="true">{c.count > 99 ? '99+' : c.count}</span>
      <span className="sr-only">{`${t.waitingForYou(c.count)}${late}`}</span>
    </span>
  );
}
