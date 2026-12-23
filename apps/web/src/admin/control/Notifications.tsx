import { useContext, useRef, useState } from 'react';

import {
  CHANNELS,
  type ChannelKey,
  channelOn,
  type ChoiceChange,
  type EventChoice,
  type LoggedEmail,
  loadEmailLog,
  loadNotifications,
  type NotifyEvent,
  type NotifyOverview,
  setNotifications,
  unknownPlaceholders,
} from '../../data/email';
import { fillSamples } from '../../data/whatsapp';
import { when } from '../../shared/format';
import { InSettingsSection, PageTitle } from '../../shared/pageTitle';
import { Badge, ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { ct } from '../../strings/control';
import { et } from '../../strings/email';
import { Dialog, Form, FormError, SelectField, TextArea, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { SourceBadge } from '../components/override';
import { useWorkspace } from '../Workspace';
import { useSettingsScope } from './scope';

// Master Control → Notifications (docs/EMAIL.md §2): every notification StoryMaze sends, from the one list on the
// server (functions/src/core/notifyRegistry.ts), and the channels each goes out on: in the app, on WhatsApp, by
// email. The organization chooses; a branch may choose otherwise for itself, and each of its choices says where it
// comes from (D31). The organization words its emails. Server: functions/src/messaging/notifications.ts.

/** In a branch's list: the branch follows the organization. */
const FOLLOW = '';
type BranchChoice = 'on' | 'off' | typeof FOLLOW;
const toChoice = (v: boolean | undefined): BranchChoice => (v === undefined ? FOLLOW : v ? 'on' : 'off');
const fromChoice = (c: BranchChoice): boolean | null => (c === FOLLOW ? null : c === 'on');

type Edits = Record<string, Partial<Record<ChannelKey, boolean | null>>>;

function EventCell({ e }: { e: NotifyEvent }) {
  return (
    <th scope="row">
      <strong>{e.label}</strong>
      {e.planned && (
        <>
          {' '}
          <Badge tone="info">{et.planned}</Badge>
        </>
      )}
      <div className="muted small">{e.when}</div>
      <div className="small">{et.who(e.who)}</div>
      {e.planned && <div className="muted small">{et.plannedHint}</div>}
    </th>
  );
}

function Channels({ orgId, data, onSaved, onWording }: { orgId: string; data: NotifyOverview; onSaved: () => void; onWording: (e: NotifyEvent) => void }) {
  const { branches } = useWorkspace();
  const active = branches.filter((b) => b.status === 'ACTIVE');
  // Inside Master Control its "Settings for" at the top chooses where; on its own the page has a picker of its own.
  const scope = useSettingsScope();
  const inControl = useContext(InSettingsSection);
  const [picked, setWhere] = useState<string>(FOLLOW);
  const where = inControl ? (scope.branchId ?? FOLLOW) : picked;
  const branchId = where || null;
  const own = (e: NotifyEvent): EventChoice | undefined => (branchId ? (data.branches[branchId]?.[e.key] ?? {}) : undefined);
  // What is stored where the settings are being looked at: for the organization, the channel in effect there; for a
  // branch, its own choice (null: it follows the organization).
  const stored = (e: NotifyEvent, ch: ChannelKey): boolean | null => (branchId ? (own(e)?.[ch] ?? null) : channelOn(e, ch).on);
  const [edits, setEdits] = useState<Edits>({});
  const [saved, setSaved] = useState<number | null>(null);
  const current = (e: NotifyEvent, ch: ChannelKey): boolean | null => {
    const edited = edits[e.key];
    return edited && ch in edited ? (edited[ch] ?? null) : stored(e, ch);
  };
  const pick = (e: NotifyEvent, ch: ChannelKey, v: boolean | null) => {
    setSaved(null);
    setEdits((x) => ({ ...x, [e.key]: { ...x[e.key], [ch]: v } }));
  };
  const moveTo = (b: string) => {
    setWhere(b);
    setEdits({});
    setSaved(null);
  };

  const { busy, error, issues, submit } = useSubmit(async () => {
    setSaved(null);
    // Only what changed is sent; a branch set back to "follow" sends null, which drops its own choice.
    const events: Record<string, ChoiceChange> = {};
    for (const e of data.events) {
      for (const ch of CHANNELS) {
        const v = edits[e.key]?.[ch];
        if (v === undefined || v === stored(e, ch)) continue;
        events[e.key] = { ...events[e.key], [ch]: v };
      }
    }
    if (!Object.keys(events).length) return setSaved(0);
    const result = await setNotifications(orgId, branchId, events);
    setEdits({});
    setSaved(result.changed.length);
    onSaved();
  });

  const cell = (e: NotifyEvent, ch: ChannelKey) => {
    const def = e.channels[ch];
    const label = et.channelFor(et.channels[ch], e.label);
    if (!def)
      return (
        <>
          <span aria-hidden="true" className="muted">
            {ct.modulesNone}
          </span>
          <span className="sr-only">{et.notOffered}</span>
        </>
      );
    if (def.required) return <Badge tone="info">{et.always}</Badge>;
    const v = current(e, ch);
    if (!branchId)
      return (
        <label className="check">
          <input type="checkbox" checked={!!v} onChange={(ev) => pick(e, ch, ev.target.checked)} aria-label={label} /> {v ? et.on : et.off}
        </label>
      );
    const orgOn = channelOn(e, ch).on;
    return (
      <>
        <select value={toChoice(v ?? undefined)} onChange={(ev) => pick(e, ch, fromChoice(ev.target.value as BranchChoice))} aria-label={label}>
          <option value={FOLLOW}>{et.follow(orgOn ? et.on : et.off)}</option>
          <option value="on">{et.on}</option>
          <option value="off">{et.off}</option>
        </select>
        <div>
          <SourceBadge from={v === null ? 'org' : 'branch'} />
        </div>
      </>
    );
  };

  const groups = [...new Set(data.events.map((e) => e.group))];
  return (
    <Form onSubmit={submit} issues={issues}>
      {!inControl && active.length > 0 && (
        <SelectField
          label={et.notifyWhere}
          value={where}
          options={[{ value: FOLLOW, label: et.notifyWholeOrg }, ...active.map((b) => ({ value: b.id, label: b.name }))]}
          onChange={moveTo}
          hint={branchId ? et.notifyBranchHint : undefined}
        />
      )}
      {groups.map((g) => (
        <section key={g} className="section" aria-labelledby={`notify-${g}`}>
          <h2 id={`notify-${g}`}>{et.groups[g] ?? g}</h2>
          <TableWrap label={et.groups[g] ?? g}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{et.colEvent}</th>
                  {CHANNELS.map((ch) => (
                    <th key={ch} scope="col">
                      {et.channels[ch]}
                    </th>
                  ))}
                  {!branchId && (
                    <th scope="col">
                      <span className="sr-only">{et.colActions}</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {data.events
                  .filter((e) => e.group === g)
                  .map((e) => (
                    <tr key={e.key}>
                      <EventCell e={e} />
                      {CHANNELS.map((ch) => (
                        <td key={ch} data-label={et.channels[ch]}>
                          {cell(e, ch)}
                        </td>
                      ))}
                      {!branchId && (
                        <td className="cell-actions">
                          {e.email && (
                            <>
                              <button type="button" className="btn btn-text" onClick={() => onWording(e)} aria-label={et.wordingFor(e.label)}>
                                {et.wording}
                              </button>
                              {e.email.reworded && <Badge tone="muted">{et.reworded}</Badge>}
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </TableWrap>
        </section>
      ))}
      <p className="muted small">{et.notifyWhatsAppNote}</p>
      <FormError error={error} />
      {saved !== null && <Notice tone="ok">{et.savedCount(saved)}</Notice>}
      <button type="submit" className="btn btn-filled" disabled={busy}>
        {busy ? t.saving : et.notifySave}
      </button>
    </Form>
  );
}

/** One email's subject and words, with the values it can use and a preview with example values. */
function WordingDialog({ orgId, event, onClose, onSaved }: { orgId: string; event: NotifyEvent; onClose: () => void; onSaved: () => void }) {
  const email = event.email!;
  const [subject, setSubject] = useState(email.subject);
  const [body, setBody] = useState(email.body);
  const [touched, setTouched] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const known = email.variables.map((v) => v.key);
  const listed = (names: string[]) => names.map((n) => `{{${n}}}`).join(', ');
  const check = (text: string, empty: string) => {
    if (!text.trim()) return empty;
    const unknown = unknownPlaceholders(text, known);
    return unknown.length ? et.unknownValues(listed(unknown)) : undefined;
  };
  const errors = { subject: check(subject, et.emptySubject), body: check(body, et.emptyBody) };
  const field = (f: 'subject' | 'body') => `events.${event.key}.${f}`;
  const save = useSubmit(async () => {
    setTouched(true);
    if (errors.subject || errors.body) return;
    await setNotifications(orgId, null, { [event.key]: { subject: subject.trim(), body: body.trim() } });
    onSaved();
    onClose();
  });
  const reset = useSubmit(async () => {
    await setNotifications(orgId, null, { [event.key]: { subject: null, body: null } });
    onSaved();
    onClose();
  });
  const busy = save.busy || reset.busy;
  const insert = (key: string) => {
    const el = area.current?.querySelector('textarea');
    const token = `{{${key}}}`;
    if (!el) return setBody((b) => b + token);
    const at = el.selectionStart ?? body.length;
    setBody(body.slice(0, at) + token + body.slice(el.selectionEnd ?? at));
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at + token.length, at + token.length);
    });
  };
  const paragraphs = fillSamples(body, email.variables).split(/\n{2,}/);
  return (
    <Dialog title={et.wordingTitle(event.label)} onClose={onClose} busy={busy}>
      <Form onSubmit={save.submit} issues={save.issues}>
        <p className="muted small">
          {event.when} · {et.who(event.who)}
        </p>
        <TextField label={et.subject} name={field('subject')} value={subject} onChange={setSubject} error={touched ? errors.subject : undefined} autoComplete="off" />
        <div ref={area}>
          <TextArea label={et.body} name={field('body')} rows={10} value={body} onChange={setBody} hint={et.bodyHint} error={touched ? errors.body : undefined} />
        </div>
        <div className="chips wa-chips" role="group" aria-label={et.values}>
          {email.variables.map((v) => (
            <button key={v.key} type="button" className="chip-button" onClick={() => insert(v.key)} title={`${v.label}, ${et.valueSample(v.sample)}`}>
              {`{{${v.key}}}`}
            </button>
          ))}
        </div>
        <div className="email-preview" aria-live="polite">
          <span className="muted small">{et.preview}</span>
          <p className="email-preview-subject">
            <strong>{fillSamples(subject, email.variables)}</strong>
          </p>
          {paragraphs.map((p, i) => (
            <p key={i}>{p}</p>
          ))}
          <p className="muted small">{et.previewNote}</p>
        </div>
        <FormError error={save.error ?? reset.error} />
        <div className="dialog-actions">
          {email.reworded && (
            <button type="button" className="btn btn-text" onClick={() => void reset.submit()} disabled={busy}>
              {reset.busy ? t.saving : et.useStandard}
            </button>
          )}
          <button type="button" className="btn btn-text" onClick={onClose} disabled={busy}>
            {t.cancel}
          </button>
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {save.busy ? t.saving : t.save}
          </button>
        </div>
      </Form>
    </Dialog>
  );
}

function EmailLog({ orgId, events }: { orgId: string; events: NotifyEvent[] }) {
  const { branchName } = useWorkspace();
  const log = useAsync(() => loadEmailLog(orgId), [orgId]);
  const label = (key: string) => events.find((e) => e.key === key)?.label ?? key;
  const note = (m: LoggedEmail) => [m.error, m.attempts > 1 ? et.logTries(m.attempts) : null].filter(Boolean).join(' · ');
  return (
    <section className="section" aria-labelledby="email-log">
      <h2 id="email-log">{et.logHeading}</h2>
      <p className="muted">{et.logIntro}</p>
      {log.loading ? (
        <SkeletonRows />
      ) : log.error || !log.data ? (
        <ErrorState message={log.error ?? ''} onRetry={log.reload} />
      ) : !log.data.emails.length ? (
        <p className="muted">{et.logEmpty}</p>
      ) : (
        <TableWrap label={et.logHeading}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{et.logWhen}</th>
                <th scope="col">{et.logEvent}</th>
                <th scope="col">{et.logTo}</th>
                <th scope="col">{et.logStatus}</th>
                <th scope="col">{et.logNote}</th>
              </tr>
            </thead>
            <tbody>
              {log.data.emails.map((m) => (
                <tr key={m.id}>
                  <td data-label={et.logWhen}>{when(m.at)}</td>
                  <td data-label={et.logEvent}>
                    {label(m.event)}
                    {m.branchId && <div className="muted small">{branchName(m.branchId)}</div>}
                  </td>
                  <td data-label={et.logTo}>{[m.recipient, m.to].filter(Boolean).join(' · ')}</td>
                  <td data-label={et.logStatus}>
                    <Badge tone={m.status === 'SENT' ? 'ok' : m.status === 'FAILED' ? 'danger' : 'muted'}>{et.statuses[m.status] ?? m.status}</Badge>
                  </td>
                  <td data-label={et.logNote}>{note(m)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </section>
  );
}

export function NotificationsPage() {
  const { org } = useWorkspace();
  const scope = useSettingsScope();
  const data = useAsync(() => (org ? loadNotifications(org.id) : Promise.resolve(null)), [org?.id]);
  const [wording, setWording] = useState<NotifyEvent | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  if (!org) return <NoOrgState />;
  const d = data.data;
  return (
    <>
      <header className="page-header">
        <PageTitle>{et.notifyTitle}</PageTitle>
        <p className="muted">{et.notifyIntro}</p>
      </header>
      {data.loading ? (
        <SkeletonRows />
      ) : data.error || !d ? (
        <ErrorState message={data.error ?? ''} onRetry={data.reload} />
      ) : (
        <>
          {!d.email.ready && <Notice tone="warn">{et.emailNotReady}</Notice>}
          {d.email.module !== 'ON' && <Notice tone="warn">{et.emailModuleOff}</Notice>}
          {notice && <Notice tone="ok">{notice}</Notice>}
          <Channels
            key={`${org.id}:${scope.branchId ?? ''}`}
            orgId={org.id}
            data={d}
            onSaved={data.reload}
            onWording={(e) => {
              setNotice(null);
              setWording(e);
            }}
          />
          <EmailLog orgId={org.id} events={d.events} />
          {wording && (
            <WordingDialog
              orgId={org.id}
              event={wording}
              onClose={() => setWording(null)}
              onSaved={() => {
                setNotice(et.wordingSaved);
                data.reload();
              }}
            />
          )}
        </>
      )}
    </>
  );
}
