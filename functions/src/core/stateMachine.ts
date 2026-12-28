import type { Permission } from '../generated/rbac.js';
import { errors } from './errors.js';

/**
 * Declared state machines (docs/STATE_MACHINES.md, generated from functions/src/machines). A record with a declared
 * machine moves only along the transitions it declares: a new record starts through `start`, every later status write
 * goes through `assert` from the status stored now, and anything else is refused with `failed-precondition` /
 * INVALID_TRANSITION before a document is written. Commands keep their own checks too (who may act, the reason a
 * client branches on); the machine is what no path can get round.
 */

/**
 * Who besides a permission holder may make a move. `report` is a provider's report from outside (a courier's
 * tracking, Meta's delivery reports): one may arrive late, twice or out of order, so a report makes only the moves
 * declared for it (`canMoveBy`) and any other is skipped rather than refused.
 */
export type Mover = 'member' | 'employee' | 'system' | 'report';

export interface Transition<S extends string> {
  from: S;
  to: S;
  /** What the move is and when it happens, in plain words (shown in docs/STATE_MACHINES.md). */
  note: string;
  /** The permission the command making it checks (the command still checks the scope: the branch, the member). */
  permission?: Permission | readonly Permission[];
  /**
   * Who may also make it without that permission: the member or employee the record is about (their own request), or
   * StoryMaze itself (a scheduled sweep, a provider's webhook, a step after a commit).
   */
  by?: readonly Mover[];
  /** The audit action recorded with it (core/audit.ts), when the move is audited. */
  action?: string | readonly string[];
}

export interface MachineSpec<S extends string> {
  /** Key, e.g. `copy`. */
  name: string;
  /** What one record is, as in "This copy is …". */
  title: string;
  /** Where the records are kept, for the docs, e.g. `orgs/{orgId}/copies` (`status` unless `field` says otherwise). */
  collection: string;
  /** The field that holds the status (default `status`). */
  field?: string;
  /** A short paragraph for the docs: what the machine covers. */
  summary: string;
  /** Every status, with what it means in plain words ("is …"). */
  states: Readonly<Record<S, string>>;
  /** The statuses a new record may start in. */
  initial: readonly S[];
  /**
   * Statuses only records from before a change may still hold: nothing starts or moves a record into one, and each
   * has a move out (the morning job's, or the same moves as the status that replaced it).
   */
  retired?: readonly S[];
  transitions: readonly Transition<S>[];
}

export class StateMachine<S extends string> {
  readonly name: string;
  readonly title: string;
  readonly collection: string;
  readonly field: string;
  readonly summary: string;
  readonly states: readonly S[];
  readonly initial: readonly S[];
  readonly retired: readonly S[];
  readonly transitions: readonly Transition<S>[];
  private readonly labels: Readonly<Record<S, string>>;
  private readonly moves = new Map<string, Transition<S>>();

  constructor(spec: MachineSpec<S>) {
    this.name = spec.name;
    this.title = spec.title;
    this.collection = spec.collection;
    this.field = spec.field ?? 'status';
    this.summary = spec.summary;
    this.labels = spec.states;
    this.states = Object.keys(spec.states) as S[];
    this.initial = spec.initial;
    this.retired = spec.retired ?? [];
    this.transitions = spec.transitions;
    // A declaration that names a status it doesn't list, or a move twice, is a bug in it: refused when the module loads.
    if (!spec.initial.length) throw new Error(`${spec.name}: no initial status`);
    for (const s of spec.initial) if (!this.has(s)) throw new Error(`${spec.name}: initial status ${s} is not declared`);
    for (const t of spec.transitions) {
      if (!this.has(t.from) || !this.has(t.to)) throw new Error(`${spec.name}: unknown status in ${t.from} -> ${t.to}`);
      const key = `${t.from}>${t.to}`;
      if (this.moves.has(key)) throw new Error(`${spec.name}: ${t.from} -> ${t.to} is declared twice`);
      this.moves.set(key, t);
    }
    for (const s of this.retired) {
      if (!this.has(s) || spec.initial.includes(s)) throw new Error(`${spec.name}: retired status ${s} is not declared, or is initial`);
      if (spec.transitions.some((t) => t.to === s)) throw new Error(`${spec.name}: a move goes into the retired status ${s}`);
      if (!spec.transitions.some((t) => t.from === s)) throw new Error(`${spec.name}: the retired status ${s} has no move out`);
    }
  }

  /** Whether `s` is one of this machine's statuses. */
  has(s: unknown): s is S {
    return typeof s === 'string' && Object.prototype.hasOwnProperty.call(this.labels, s);
  }

  /** A status in plain words (an unknown one as it is). */
  label(s: string): string {
    return this.has(s) ? this.labels[s] : s;
  }

  /** The declared move from `from` to `to`, if there is one. */
  find(from: string, to: string): Transition<S> | undefined {
    return this.moves.get(`${from}>${to}`);
  }

  /** Where a record in `from` may go next. */
  next(from: string): S[] {
    return this.transitions.filter((t) => t.from === from).map((t) => t.to);
  }

  /** A status nothing leaves. */
  isFinal(s: S): boolean {
    return !this.transitions.some((t) => t.from === s);
  }

  /** Whether a new record may start in `to`. */
  canStart(to: string): boolean {
    return this.has(to) && this.initial.includes(to);
  }

  /**
   * The status a new record starts in, or a refusal (`failed-precondition` / INVALID_TRANSITION) when `to` isn't one
   * of the machine's initial statuses. Only for a record being created: a write to one that exists goes through
   * `assert` from its stored status, so a stored record with no status can never pass as new.
   */
  start(to: S): S {
    if (this.canStart(to)) return to;
    throw errors.conflict('INVALID_TRANSITION', `A new ${this.title} can't start as ${this.label(to)}.`);
  }

  /**
   * Whether a record in `from` may move to `to`. A `from` the machine doesn't declare (missing, or a value it doesn't
   * know) never moves. For screens deciding what to offer, and for a step that leaves a record alone when another
   * path has already moved it.
   */
  canMove(from: string, to: string): boolean {
    return this.has(from) && this.moves.has(`${from}>${to}`);
  }

  /**
   * Whether `mover` may make the move from `from` to `to`: a declared move that names it in `by`. Reports from outside
   * (`report`) use it to skip anything not declared for them, such as an earlier step arriving late.
   */
  canMoveBy(from: string, to: string, mover: Mover): boolean {
    return this.canMove(from, to) && (this.find(from, to)?.by ?? []).includes(mover);
  }

  /**
   * The status to write for a move from the stored status `from` to `to`, or a refusal: `failed-precondition` /
   * INVALID_TRANSITION with a plain message, thrown before anything is written. A `from` the machine doesn't declare
   * (a missing status included) is refused. `subject` names the record in the message (default "This <title>").
   * `action` pins the move to the one audited as that action, where two named steps reach the same status (an
   * employee's "mark as joined" and "withdraw resignation").
   */
  assert(from: string, to: S, opts: { subject?: string; action?: string } = {}): S {
    const step = this.canMove(from, to) ? this.find(from, to) : undefined;
    if (step && (!opts.action || actionsOf(step).includes(opts.action))) return to;
    throw errors.conflict('INVALID_TRANSITION', this.refusal(from, to, opts));
  }

  private refusal(from: unknown, to: S, opts: { subject?: string; action?: string }): string {
    const subject = opts.subject ?? `This ${this.title}`;
    if (from === null || from === undefined || from === '') return `${subject} has no status, so it can't become ${this.label(to)}.`;
    if (!this.has(from)) return `${subject} has a status StoryMaze doesn't know (${String(from)}), so it can't become ${this.label(to)}.`;
    if (opts.action) return `This can't be done while the ${this.title} is ${this.label(from)}.`;
    return `${subject} is ${this.label(from)} and can't become ${this.label(to)}.`;
  }
}

/** A transition's audit actions as a list. */
export const actionsOf = (t: Pick<Transition<string>, 'action'>): readonly string[] => (t.action === undefined ? [] : typeof t.action === 'string' ? [t.action] : t.action);

/** A transition's permissions as a list. */
export const permissionsOf = (t: Pick<Transition<string>, 'permission'>): readonly Permission[] => (t.permission === undefined ? [] : typeof t.permission === 'string' ? [t.permission] : t.permission);
