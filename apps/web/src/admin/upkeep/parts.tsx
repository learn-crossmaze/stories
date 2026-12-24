// Pieces shared by Facility's pages (docs/FACILITY.md): the status and priority badges, who a task is given to in words,
// the category words, and the fields that say who does a task (someone on staff, a handyman from the list, someone
// called once, or nobody yet) and what it is (priority, category, due date, asset, steps).
import { useState } from 'react';

import { type Choice, choicesToOffer, choiceWords } from '../../data/control';
import { type AssignTo, listHandymen, upkeepAssets, upkeepStaff, type UpkeepStatus, type UpkeepTask, type Urgency, URGENCIES } from '../../data/upkeep';
import { makeStatusBadge, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { uk } from '../../strings/upkeep';
import { SelectField, TextArea, TextField } from '../components/Dialog';

export const TaskBadge = makeStatusBadge<UpkeepStatus>(
  { REPORTED: 'warn', SET_ASIDE: 'muted', OPEN: 'info', IN_PROGRESS: 'info', ON_HOLD: 'warn', DONE: 'warn', CLOSED: 'ok', CLOSED_UNATTESTED: 'danger', CANCELLED: 'muted' },
  uk.status,
);
export const UrgencyBadge = makeStatusBadge<Urgency>({ LOW: 'muted', NORMAL: 'info', HIGH: 'warn', URGENT: 'danger' }, uk.urgency);

/** Who a task was given to, in words. */
export const assigneeText = (task: Pick<UpkeepTask, 'assignee'>) => (!task.assignee ? uk.nobody : task.assignee.kind === 'STAFF' ? task.assignee.name : uk.handyman(task.assignee.name));

/** A category's words: the console's for a standard one, the organisation's for one it added. */
export const categoryText = (list: Choice[], key: string | null) => (key ? choiceWords(uk.category, list, key) : uk.categoryNone);

export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const PHONE = /^\+?[0-9 ]{8,16}$/;

type Kind = 'NOBODY' | 'STAFF' | 'LISTED' | 'HANDYMAN';

/**
 * Who does a task: someone on staff at the branch, a handyman from the list, someone called once, or (when `nobody` is
 * allowed) nobody yet, so the first to start it takes it. Reads the branch's staff and handymen (managers only). Gives
 * what to send, what is wrong with it, and its fields (errors shown once `touched`).
 */
export function useAssignee(orgId: string, branchId: string, start: UpkeepTask['assignee'] | null, nobody: boolean) {
  const staff = useAsync(() => upkeepStaff(orgId, branchId), [orgId, branchId]);
  const handymen = useAsync(() => listHandymen(orgId, branchId).then((r) => r.handymen), [orgId, branchId]);
  const startKind: Kind = !start ? (nobody ? 'NOBODY' : 'STAFF') : start.kind === 'STAFF' ? 'STAFF' : start.handymanId ? 'LISTED' : 'HANDYMAN';
  const [kind, setKind] = useState<Kind>(startKind);
  const [uid, setUid] = useState(start?.kind === 'STAFF' ? start.uid : '');
  const [handymanId, setHandymanId] = useState(start?.kind === 'HANDYMAN' ? (start.handymanId ?? '') : '');
  const [name, setName] = useState(start?.kind === 'HANDYMAN' && !start.handymanId ? start.name : '');
  const [phone, setPhone] = useState(start?.kind === 'HANDYMAN' && !start.handymanId ? start.phone : '');
  const people = staff.data ?? [];
  const listed = handymen.data ?? [];
  const chosenUid = uid || people[0]?.uid || '';
  const chosenHandyman = handymanId || listed[0]?.handymanId || '';
  const errors = {
    uid: kind === 'STAFF' && !chosenUid ? uk.staffNone : undefined,
    handymanId: kind === 'LISTED' && !chosenHandyman ? uk.listedNone : undefined,
    name: kind === 'HANDYMAN' && name.trim().length < 2 ? uk.handymanNameError : undefined,
    phone: kind === 'HANDYMAN' && !PHONE.test(phone.trim()) ? uk.handymanPhoneError : undefined,
  };
  const to: AssignTo =
    kind === 'NOBODY' ? null : kind === 'STAFF' ? { kind, uid: chosenUid } : kind === 'LISTED' ? { kind, handymanId: chosenHandyman } : { kind, name: name.trim(), phone: phone.trim() };
  const kinds: { value: Kind; label: string }[] = [
    ...(nobody ? [{ value: 'NOBODY' as const, label: uk.toNobody }] : []),
    { value: 'STAFF', label: uk.toStaff },
    { value: 'LISTED', label: uk.toListed },
    { value: 'HANDYMAN', label: uk.toHandyman },
  ];
  const fields = (touched: boolean) => {
    const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
    return (
      <>
        <SelectField name="to.kind" label={uk.toKind} value={kind} onChange={setKind} options={kinds} />
        {kind === 'STAFF' &&
          (staff.loading && !staff.data ? (
            <SkeletonRows rows={1} />
          ) : (
            <SelectField name="to.uid" label={uk.staffLabel} value={chosenUid} onChange={setUid} options={people.map((p) => ({ value: p.uid, label: p.name }))} error={err('uid')} />
          ))}
        {kind === 'LISTED' &&
          (handymen.loading && !handymen.data ? (
            <SkeletonRows rows={1} />
          ) : (
            <SelectField
              name="to.handymanId"
              label={uk.listedLabel}
              value={chosenHandyman}
              onChange={setHandymanId}
              options={listed.map((h) => ({ value: h.handymanId, label: uk.listedOption(h.name, h.tags.map((tg) => uk.tag[tg] ?? tg).join(', ')) }))}
              error={err('handymanId')}
            />
          ))}
        {kind === 'HANDYMAN' && (
          <>
            <TextField name="to.name" label={uk.handymanName} value={name} onChange={setName} error={err('name')} />
            <TextField name="to.phone" label={uk.handymanPhone} type="tel" value={phone} onChange={setPhone} error={err('phone')} />
          </>
        )}
      </>
    );
  };
  return { to, error: Object.values(errors).find(Boolean), fields };
}

/** The priority of a task. */
export function PriorityField({ value, onChange, label = uk.priorityLabel }: { value: Urgency; onChange: (u: Urgency) => void; label?: string }) {
  return <SelectField name="urgency" label={label} value={value} onChange={onChange} options={URGENCIES.map((u) => ({ value: u, label: uk.urgency[u] }))} />;
}

/** The category of a task: those switched on, and the one it has (switched off since, it keeps it). */
export function CategoryField({ list, value, onChange }: { list: Choice[]; value: string; onChange: (v: string) => void }) {
  const options = [{ value: '', label: uk.categoryNone }, ...choicesToOffer(list, value || null).map((c) => ({ value: c.key, label: categoryText(list, c.key) }))];
  return <SelectField name="category" label={uk.categoryPick} value={value} onChange={onChange} options={options} />;
}

/** The asset a task is about, from the branch's assets still in use. */
export function AssetField({ orgId, branchId, value, onChange }: { orgId: string; branchId: string; value: string; onChange: (v: string) => void }) {
  const assets = useAsync(() => upkeepAssets(orgId, branchId), [orgId, branchId]);
  if (assets.loading && !assets.data) return <SkeletonRows rows={1} />;
  const options = [{ value: '', label: uk.assetNone }, ...(assets.data ?? []).map((a) => ({ value: a.assetId, label: uk.assetText(a.tag, a.name) }))];
  return <SelectField name="assetId" label={uk.assetLabel} value={value} onChange={onChange} options={options} />;
}

/** Steps as lines of text, one per line. */
export function StepsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <TextArea name="subtasks" label={uk.stepsLabel} hint={uk.stepsHint} value={value} onChange={onChange} rows={4} />;
}

export const stepLines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
