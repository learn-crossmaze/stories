// The header bell, as in LITMUS (D94): "Waiting for you", the pages where work waits for this person with how many and
// how long the oldest has waited, most overdue first; then the notifications (decisions others made on their requests).
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../auth/AuthContext';
import { type AppNotification, markRead, watchNotifications } from '../data/notifications';
import { Icon } from '../shared/ui';
import { t } from '../strings';
import { ht } from '../strings/hr';
import { paths } from '../paths';
import { byUrgency, entryCount, type MenuCount } from './attention';
import { isGroup, type NavEntry, type NavItem } from './nav';

const when = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** A menu entry with work waiting, and the page to open for it (a module's tab with the most urgent work). */
interface Waiting {
  item: NavItem;
  to: string;
  c: MenuCount;
}

/** The menu's entries with something waiting, most urgent first. */
export function waitingList(entries: NavEntry[], at: (to: string) => MenuCount | undefined): Waiting[] {
  const items = entries.flatMap((e) => (isGroup(e) ? e.items : [e])).filter((i) => !i.soon && !i.upcoming);
  const out: Waiting[] = [];
  for (const item of items) {
    const c = entryCount(item, at);
    if (!c) continue;
    const tabs = (item.tabs ?? []).filter((tab) => !tab.soon && !tab.upcoming);
    const busiest = tabs
      .map((tab) => ({ to: tab.to, c: at(tab.to) }))
      .filter((x): x is { to: string; c: MenuCount } => !!x.c)
      .sort((a, b) => byUrgency(a.c, b.c))[0];
    out.push({ item, to: busiest?.to ?? item.to, c });
  }
  return out.sort((a, b) => byUrgency(a.c, b.c));
}

/**
 * Whether the bell rings for a new total: only once the first count of a place is complete (`settled`), and only for a
 * rise on the total seen then. Until then the counts arrive one read at a time, which is no news. Gives the total to
 * remember (null: none yet, e.g. after a change of organisation or branch, which counts afresh).
 */
export function ringFor(before: number | null, count: number, settled: boolean): { ring: boolean; seen: number | null } {
  if (!settled) return { ring: false, seen: null };
  return { ring: before !== null && count > before, seen: count };
}

export function NotificationBell({ entries, at, total, settled }: { entries: NavEntry[]; at: (to: string) => MenuCount | undefined; total: MenuCount | undefined; settled: boolean }) {
  const { user } = useAuth();
  const [list, setList] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // A short ring when the count goes up after the first complete count (as LITMUS; none for those who ask for less
  // motion). Not when the console opens with work already waiting: that is what the count itself shows.
  const seen = useRef<number | null>(null);
  const [ringing, setRinging] = useState(false);
  const count = total?.count ?? 0;

  // The listener follows the signed-in person, not each new user object Auth hands out for them.
  const uid = user?.uid;
  useEffect(() => {
    if (!uid) return;
    // A failed listener (offline, rules) just leaves the notifications empty.
    return watchNotifications(uid, setList, () => setList([]));
  }, [uid]);

  useEffect(() => {
    const { ring, seen: now } = ringFor(seen.current, count, settled);
    seen.current = now;
    if (!ring) return;
    setRinging(true);
    const stop = window.setTimeout(() => setRinging(false), 1400);
    return () => window.clearTimeout(stop);
  }, [count, settled]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  if (!user) return null;
  const unread = list.filter((n) => !n.read);
  const read = (ids: string[]) => void markRead(user.uid, ids).catch(() => undefined);
  const work = open ? waitingList(entries, at) : [];

  return (
    <div className="bell" ref={ref}>
      <button
        ref={button}
        type="button"
        className={`icon-button bell-button${ringing ? ' ringing' : ''}${unread.length ? ' has-new' : ''}`}
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={ht.bellLabel(count, unread.length)}
        title={ht.waitingTitle}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="bell" />
        {total && (
          <span className={`bell-count${total.level === 'normal' ? '' : ` ${total.level}`}`} aria-hidden="true">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
      {open && (
        <div className="bell-panel" id={panelId} role="region" aria-label={ht.waitingTitle}>
          <div className="bell-head">
            <h2>{ht.waitingTitle}</h2>
          </div>
          {work.length === 0 ? (
            <p className="muted bell-empty">{ht.bellNothingWaiting}</p>
          ) : (
            <ul className="bell-work">
              {work.map((w) => (
                <li key={w.item.id ?? w.item.to}>
                  <Link to={w.to} className={`bell-work-item${w.c.level === 'normal' ? '' : ` ${w.c.level}`}`} onClick={() => setOpen(false)}>
                    <Icon name={w.item.icon} />
                    <span className="bell-what">
                      <strong>{w.item.label}</strong>
                      <small>{ht.waitingLine(w.c.count, w.c.level === 'normal' ? null : w.c.overdueDays)}</small>
                    </span>
                    <span className={`nav-count${w.c.level === 'normal' ? '' : ` ${w.c.level}`}`} aria-hidden="true">
                      {w.c.count > 99 ? '99+' : w.c.count}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <div className="bell-head bell-head-second">
            <h2>{ht.notifications}</h2>
            {unread.length > 0 && (
              <button type="button" className="btn btn-text" onClick={() => read(unread.map((n) => n.id))}>
                {ht.markAllRead}
              </button>
            )}
          </div>
          {list.length === 0 ? (
            <p className="muted bell-empty">{ht.noNotifications}</p>
          ) : (
            <ul className="bell-list">
              {list.map((n) => {
                const content = (
                  <>
                    <span className="bell-title">
                      {!n.read && <span className="bell-dot" aria-label={ht.unread} />}
                      {n.title}
                    </span>
                    {n.body && <span className="bell-body">{n.body}</span>}
                    {n.at && <span className="bell-when">{when.format(n.at)}</span>}
                  </>
                );
                return (
                  <li key={n.id} className={n.read ? 'bell-item' : 'bell-item bell-unread'}>
                    {n.link ? (
                      <Link
                        to={n.link}
                        onClick={() => {
                          if (!n.read) read([n.id]);
                          setOpen(false);
                        }}
                      >
                        {content}
                      </Link>
                    ) : (
                      <div>{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <Link to={paths.admin} className="bell-all" onClick={() => setOpen(false)}>
            {t.openDashboard}
          </Link>
        </div>
      )}
    </div>
  );
}
