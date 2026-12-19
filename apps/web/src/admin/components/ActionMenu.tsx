import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Link } from 'react-router';

import { Icon, type IconName } from '../../shared/ui';
import { rc } from '../../strings/records';

/**
 * One thing a page's More or Bulk actions menu can do: run something (open a dialog, save a file) or go somewhere.
 * An action that can't be used yet stays listed, greyed out, with why in plain words (`disabledReason`), so people
 * learn it is there and what it needs; an action the person may never use is left out of the list.
 */
export interface MenuAction {
  key: string;
  label: string;
  icon?: IconName;
  /** Why it can't be used now ("Choose at least one member"): listed but not usable. */
  disabledReason?: string | null;
  onSelect?: () => void;
  /** A page to open instead. */
  to?: string;
  /** Removes or ends something: shown in the danger colour. */
  danger?: boolean;
}

/**
 * A menu button (WAI-ARIA menu button pattern, docs/UI.md §Page actions): the button says it opens a menu; the menu's
 * items are reached with the arrow keys, Home and End; Escape closes it and returns to the button, Tab closes it and
 * moves on, and a click outside closes it. A disabled item can still be reached (`aria-disabled`), so a screen reader
 * hears it and its reason, which is also written under it.
 */
export function ActionMenu({ label, accessibleLabel, actions, filled }: { label: string; accessibleLabel?: string; actions: MenuAction[]; filled?: boolean }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const buttonId = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const items = () => [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];

  const close = (focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  };

  // Opening moves to the first item (or the last, from the Up arrow).
  const [focusLast, setFocusLast] = useState(false);
  useEffect(() => {
    if (!open) return;
    const all = items();
    (focusLast ? all.at(-1) : all[0])?.focus();
    const onClick = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open, focusLast]);

  const onButtonKey = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    setFocusLast(e.key === 'ArrowUp');
    setOpen(true);
  };

  const onMenuKey = (e: ReactKeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      e.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    };
    if (e.key === 'ArrowDown') move(at + 1);
    else if (e.key === 'ArrowUp') move(at - 1);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(all.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') close(false);
  };

  const choose = (a: MenuAction) => {
    if (a.disabledReason) return;
    close(!a.to);
    a.onSelect?.();
  };

  return (
    <div className="action-menu" ref={box}>
      <button
        ref={button}
        id={buttonId}
        type="button"
        className={filled ? 'btn btn-filled' : 'btn btn-outlined'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={accessibleLabel}
        onClick={() => {
          setFocusLast(false);
          setOpen((o) => !o);
        }}
        onKeyDown={onButtonKey}
      >
        {label} <Icon name="arrowDown" />
      </button>
      <div className="action-menu-list" id={menuId} role="menu" aria-labelledby={buttonId} hidden={!open} onKeyDown={onMenuKey}>
        {actions.map((a) => {
          const reasonId = `${menuId}-${a.key}`;
          const body = (
            <>
              {a.icon && <Icon name={a.icon} />}
              <span className="action-menu-text">
                <span>{a.label}</span>
                {a.disabledReason && (
                  <span className="action-menu-reason" id={reasonId}>
                    {a.disabledReason}
                  </span>
                )}
              </span>
            </>
          );
          const common = {
            role: 'menuitem',
            tabIndex: -1,
            className: a.danger ? 'action-menu-item danger' : 'action-menu-item',
            'aria-disabled': a.disabledReason ? true : undefined,
            'aria-describedby': a.disabledReason ? reasonId : undefined,
          } as const;
          return a.to && !a.disabledReason ? (
            <Link key={a.key} to={a.to} {...common} onClick={() => close(false)}>
              {body}
            </Link>
          ) : (
            <button key={a.key} type="button" {...common} onClick={() => choose(a)}>
              {body}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A record page's "More" menu: what can be done to the record, beyond the one main action left on the page. */
export function MoreMenu({ what, actions }: { what: string; actions: MenuAction[] }) {
  if (!actions.length) return null;
  return <ActionMenu label={rc.more} accessibleLabel={rc.moreFor(what)} actions={actions} />;
}

/**
 * A list's "Bulk actions" menu: what can be done to the rows chosen with their tick boxes (`actions`; with none chosen,
 * each says so, `noneChosen`, instead of what else it may be waiting for), then what works on everyone the list's
 * filters match (`listActions`).
 */
export function BulkMenu({ count, noneChosen, actions, listActions = [] }: { count: number; noneChosen: string; actions: MenuAction[]; listActions?: MenuAction[] }) {
  if (!actions.length && !listActions.length) return null;
  return <ActionMenu label={count ? rc.bulkCount(count) : rc.bulk} actions={[...actions.map((a) => (count ? a : { ...a, disabledReason: noneChosen })), ...listActions]} />;
}

/**
 * Tick boxes for the rows of a list, for its Bulk actions: which are chosen, and the "all shown" box (checked when
 * every row shown is chosen; mixed when some are). Choices are kept by id while the list pages on.
 */
export function useRowChoice<T extends { id: string }>(rows: T[]) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const shown = rows.filter((r) => chosen.has(r.id));
  const all = rows.length > 0 && shown.length === rows.length;
  const toggle = (id: string) =>
    setChosen((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setChosen(all ? new Set() : new Set(rows.map((r) => r.id)));
  return {
    /** The chosen rows among those loaded, in the list's order. */
    rows: shown,
    has: (id: string) => chosen.has(id),
    toggle,
    toggleAll,
    clear: () => setChosen(new Set()),
    all,
    some: shown.length > 0 && !all,
  };
}

/** The "choose every row shown" tick box of a list's heading. */
export function ChooseAll({ choice, label }: { choice: { all: boolean; some: boolean; toggleAll: () => void }; label: string }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = choice.some;
  }, [choice.some]);
  return <input ref={box} type="checkbox" checked={choice.all} onChange={choice.toggleAll} aria-label={label} />;
}
