// The form for recording an incident or changing what it says (docs/INCIDENTS.md): when and where, its kind and
// severity, the people involved (a member found from their record, or anyone by name), what happened and what was
// done at once. The server checks every record picked and names people as their record says.
import { useEffect, useState } from 'react';

import { useAuth } from '../../auth/AuthContext';
import { can } from '../../auth/claims';
import {
  type Incident,
  type IncidentInput,
  type IncidentKind,
  MAX_PEOPLE,
  type Person,
  PERSON_KINDS,
  type PersonKind,
  recordIncident,
  SEVERITIES,
  type Severity,
  updateIncident,
} from '../../data/incidents';
import { choicesToOffer, choiceWords, startChoice } from '../../data/control';
import { todayIST } from '../../shared/dates';
import { inc } from '../../strings/incidents';
import { Dialog, DialogActions, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { MemberPicker } from '../members/Members';
import { useControl } from '../useControl';

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** The form's own checks (the server checks again). */
export function incidentProblems(f: IncidentInput, today = todayIST()) {
  return {
    occurredOn: /^\d{4}-\d{2}-\d{2}$/.test(f.occurredOn) && f.occurredOn <= today ? undefined : inc.errors.day,
    occurredAt: f.occurredAt === '' || TIME.test(f.occurredAt) ? undefined : inc.errors.time,
    place: f.place.trim().length >= 2 ? undefined : inc.errors.place,
    description: f.description.trim().length >= 10 ? undefined : inc.errors.description,
    people: f.people.some((p) => p.name.trim().length < 2) ? inc.errors.name : undefined,
  };
}

function PeopleField({ orgId, branchId, people, onChange, touched }: { orgId: string; branchId: string; people: Person[]; onChange: (p: Person[]) => void; touched: boolean }) {
  const { claims } = useAuth();
  const set = (i: number, patch: Partial<Person>) => onChange(people.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const full = people.length >= MAX_PEOPLE;
  return (
    <fieldset className="choices span-2">
      <legend>{inc.people}</legend>
      <p className="field-hint">{inc.peopleHint}</p>
      {people.map((p, i) => (
        <div key={i} className="form-grid-3">
          <SelectField<PersonKind>
            name={`people.${i}.kind`}
            label={inc.personKindLabel(i + 1)}
            value={p.kind}
            onChange={(kind) => set(i, { kind, memberId: null, employeeId: null })}
            options={PERSON_KINDS.map((k) => ({ value: k, label: inc.personKind[k] }))}
          />
          <TextField
            name={`people.${i}.name`}
            label={inc.personName(i + 1)}
            hint={p.memberId || p.employeeId ? inc.fromRecord : undefined}
            value={p.name}
            onChange={(name) => set(i, { name, memberId: null, employeeId: null })}
            error={touched && p.name.trim().length < 2 ? inc.errors.name : undefined}
          />
          <button type="button" className="btn btn-text" onClick={() => onChange(people.filter((_, j) => j !== i))}>
            {inc.removePerson(i + 1)}
          </button>
        </div>
      ))}
      {!full && (
        <>
          <button type="button" className="btn btn-text" onClick={() => onChange([...people, { kind: 'VISITOR', name: '', memberId: null, employeeId: null }])}>
            {inc.addPerson}
          </button>
          {can(claims, 'members.view', orgId, branchId) && (
            <MemberPicker
              orgId={orgId}
              branchId={branchId}
              label={inc.pickMember}
              onPick={(m) => !people.some((p) => p.memberId === m.id) && onChange([...people, { kind: 'MEMBER', name: m.fullName, memberId: m.id, employeeId: null }])}
            />
          )}
        </>
      )}
    </fieldset>
  );
}

const blank = (kind: string): IncidentInput => ({ occurredOn: todayIST(), occurredAt: '', place: '', kind, severity: 'LOW', people: [], description: '', actionTaken: '' });

/** Records a new incident at `branchId`, or changes `incident`. */
export function IncidentDialog({
  orgId,
  branchId,
  incident,
  onClose,
  onDone,
}: {
  orgId: string;
  branchId: string;
  incident?: Incident;
  onClose: () => void;
  onDone: (r: { incidentId: string; number: string }) => void;
}) {
  const { incidentKinds } = useControl();
  const [f, setF] = useState<IncidentInput>(() =>
    incident
      ? {
          occurredOn: incident.occurredOn,
          occurredAt: incident.occurredAt,
          place: incident.place,
          kind: incident.kind,
          severity: incident.severity,
          people: incident.people,
          description: incident.description,
          actionTaken: incident.actionTaken,
        }
      : // Damage, unless the organisation switched it off: then its first type.
        blank(startChoice(incidentKinds, 'DAMAGE')),
  );
  // The organisation's lists arrive after the form opened: a new incident never starts on a type no longer offered.
  useEffect(() => {
    if (!incident) setF((s) => (incidentKinds.some((c) => c.key === s.kind && !c.off) ? s : { ...s, kind: startChoice(incidentKinds, 'DAMAGE') }));
  }, [incident, incidentKinds]);
  const [restricted, setRestricted] = useState(false);
  const [touched, setTouched] = useState(false);
  const set =
    <K extends keyof IncidentInput>(k: K) =>
    (v: IncidentInput[K]) =>
      setF((s) => ({ ...s, [k]: v }));
  const problems = incidentProblems(f);
  const err = (k: keyof typeof problems) => (touched ? problems[k] : undefined);
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(problems).some(Boolean)) return;
    const input = { ...f, place: f.place.trim(), description: f.description.trim(), actionTaken: f.actionTaken.trim(), people: f.people.map((p) => ({ ...p, name: p.name.trim() })) };
    if (incident) {
      await updateIncident(orgId, incident.id, input);
      onDone({ incidentId: incident.id, number: incident.number });
    } else onDone(await recordIncident(orgId, branchId, input, restricted));
    onClose();
  });
  return (
    <Dialog title={incident ? inc.editTitle(incident.number) : inc.recordTitle} onClose={onClose} busy={busy} wide>
      <Form onSubmit={submit} issues={issues} className="form-grid">
        <TextField name="occurredOn" type="date" label={inc.occurredOn} value={f.occurredOn} onChange={set('occurredOn')} error={err('occurredOn')} />
        <TextField name="occurredAt" type="time" label={inc.occurredAt} hint={inc.occurredAtHint} value={f.occurredAt} onChange={set('occurredAt')} error={err('occurredAt')} />
        <TextField name="place" label={inc.place} hint={inc.placeHint} value={f.place} onChange={set('place')} error={err('place')} />
        <SelectField<IncidentKind>
          name="kind"
          label={inc.kindLabel}
          value={f.kind}
          onChange={set('kind')}
          options={choicesToOffer(incidentKinds, incident?.kind).map((c) => ({ value: c.key, label: choiceWords(inc.kind, incidentKinds, c.key) }))}
        />
        <SelectField<Severity> name="severity" label={inc.severityLabel} value={f.severity} onChange={set('severity')} options={SEVERITIES.map((s) => ({ value: s, label: inc.severity[s] }))} />
        <div className="span-2">
          <TextArea name="description" label={inc.description} hint={inc.descriptionHint} value={f.description} onChange={set('description')} rows={4} error={err('description')} />
        </div>
        <div className="span-2">
          <TextArea name="actionTaken" label={inc.actionTaken} hint={inc.actionTakenHint} value={f.actionTaken} onChange={set('actionTaken')} rows={2} />
        </div>
        <PeopleField orgId={orgId} branchId={branchId} people={f.people} onChange={set('people')} touched={touched} />
        {!incident && (
          <label className="check span-2">
            <input type="checkbox" checked={restricted} onChange={(e) => setRestricted(e.target.checked)} /> {inc.markRestricted}
          </label>
        )}
        <FormError error={error} />
        <DialogActions busy={busy} submitLabel={incident ? inc.edit : inc.record} onCancel={onClose} />
      </Form>
    </Dialog>
  );
}
