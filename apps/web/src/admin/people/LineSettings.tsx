// Settings → Reporting lines and notice (docs/HRMS.md §15–16; docs/DECISIONS.md D64, D65): whether leave, short
// leave, comp-off and corrections go to the person's manager first and for how many hours, and the notice period
// someone who resigns serves, the organization's and per job title. Server: functions/src/hr/settings.ts
// (hr-setApprovalLine, hr-setNoticePeriods).
import { useState } from 'react';

import { type Designation, listDesignations } from '../../data/hr';
import { LINE_LIMITS, type LineSettings, lineAndNotice, NOTICE_MAX_DAYS, type NoticeSettings, setApprovalLine, setNoticePeriods } from '../../data/resignations';
import { PageTitle } from '../../shared/pageTitle';
import { ErrorState, NoOrgState, SkeletonRows, TableWrap } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { rz } from '../../strings/resignations';
import { Form, FormError, SelectField, TextField, useSubmit } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';

const wholeIn = (v: string, lo: number, hi: number) => {
  const n = Number(v);
  return v.trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

function LineSection({ orgId, line }: { orgId: string; line: LineSettings }) {
  const [on, setOn] = useState<'ON' | 'OFF'>(line.on ? 'ON' : 'OFF');
  const [hours, setHours] = useState(String(line.escalateAfterHours));
  const [remind, setRemind] = useState(String(line.remindBeforeHours));
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  const h = wholeIn(hours, LINE_LIMITS.minEscalateHours, LINE_LIMITS.maxEscalateHours);
  const r = wholeIn(remind, 0, LINE_LIMITS.maxRemindHours);
  const hoursError = h === null ? rz.hoursError(LINE_LIMITS.minEscalateHours, LINE_LIMITS.maxEscalateHours) : undefined;
  const remindError = r === null ? rz.hoursError(0, LINE_LIMITS.maxRemindHours) : h !== null && r > 0 && r >= h ? rz.remindError : undefined;
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (hoursError || remindError || h === null || r === null) return;
    await setApprovalLine(orgId, { on: on === 'ON', escalateAfterHours: h, remindBeforeHours: r });
    setSaved(true);
  });
  return (
    <section className="section" aria-labelledby="line-h">
      <h2 id="line-h">{rz.lineTitle}</h2>
      <p className="muted">{rz.lineIntro}</p>
      {saved && <Notice tone="ok">{rz.lineSaved}</Notice>}
      <Form onSubmit={submit} issues={issues}>
        <SelectField
          label={rz.lineOn}
          name="on"
          value={on}
          onChange={setOn}
          hint={rz.lineOnHint}
          options={[
            { value: 'OFF' as const, label: rz.lineOnNo },
            { value: 'ON' as const, label: rz.lineOnYes },
          ]}
        />
        <TextField label={rz.escalateAfter} name="escalateAfterHours" type="number" value={hours} onChange={setHours} hint={rz.escalateAfterHint} error={touched ? hoursError : undefined} />
        <TextField label={rz.remindBefore} name="remindBeforeHours" type="number" value={remind} onChange={setRemind} hint={rz.remindBeforeHint} error={touched ? remindError : undefined} />
        <FormError error={error} />
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : t.save}
        </button>
      </Form>
    </section>
  );
}

function NoticeSection({ orgId, notice, titles }: { orgId: string; notice: NoticeSettings; titles: Designation[] }) {
  const [days, setDays] = useState(String(notice.defaultDays));
  const [own, setOwn] = useState<Record<string, string>>(Object.fromEntries(Object.entries(notice.byDesignation).map(([k, v]) => [k, String(v)])));
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  // Archived titles keep their days only while someone set them; new ones are offered only if active.
  const shown = titles.filter((d) => d.status === 'ACTIVE' || own[d.id] !== undefined);
  const d = wholeIn(days, 0, NOTICE_MAX_DAYS);
  const daysError = d === null ? rz.daysError(NOTICE_MAX_DAYS) : undefined;
  const ownErrors = Object.fromEntries(Object.entries(own).map(([k, v]) => [k, v.trim() === '' || wholeIn(v, 0, NOTICE_MAX_DAYS) !== null ? undefined : rz.daysError(NOTICE_MAX_DAYS)]));
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    setSaved(false);
    if (d === null || Object.values(ownErrors).some(Boolean)) return;
    const byDesignation = Object.fromEntries(Object.entries(own).flatMap(([k, v]) => (v.trim() === '' ? [] : [[k, Number(v)]])));
    await setNoticePeriods(orgId, { defaultDays: d, byDesignation });
    setSaved(true);
  });
  return (
    <section className="section" aria-labelledby="notice-h">
      <h2 id="notice-h">{rz.noticeTitle}</h2>
      <p className="muted">{rz.noticeIntro}</p>
      {saved && <Notice tone="ok">{rz.noticeSaved}</Notice>}
      <Form onSubmit={submit} issues={issues}>
        <TextField label={rz.noticeDefault} name="defaultDays" type="number" value={days} onChange={setDays} error={touched ? daysError : undefined} />
        {shown.length > 0 && (
          <>
            <h3>{rz.noticeByTitle}</h3>
            <TableWrap label={rz.noticeByTitle} cards={false}>
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{rz.noticeTitleCol}</th>
                    <th scope="col">{rz.noticeDaysCol}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((x) => (
                    <tr key={x.id}>
                      <th scope="row">{x.name}</th>
                      <td>
                        <TextField
                          label={`${rz.noticeDaysCol}: ${x.name}`}
                          name={`days-${x.id}`}
                          type="number"
                          value={own[x.id] ?? ''}
                          onChange={(v) => setOwn((o) => ({ ...o, [x.id]: v }))}
                          hint={rz.noticeSame}
                          error={touched ? ownErrors[x.id] : undefined}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </>
        )}
        <FormError error={error} />
        <button type="submit" className="btn btn-filled" disabled={busy}>
          {busy ? t.saving : t.save}
        </button>
      </Form>
    </section>
  );
}

export function LineSettingsPage() {
  const { org } = useWorkspace();
  const data = useAsync(async () => {
    if (!org) return null;
    const [config, titles] = await Promise.all([lineAndNotice(org.id), listDesignations(org.id)]);
    return { ...config, titles };
  }, [org?.id]);
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{rz.navLineSettings}</PageTitle>
      </header>
      {data.loading && !data.data ? (
        <SkeletonRows rows={4} />
      ) : data.error || !data.data ? (
        <ErrorState message={data.error ?? t.errorGeneric} onRetry={data.reload} />
      ) : (
        <>
          <LineSection orgId={org.id} line={data.data.line} />
          <NoticeSection orgId={org.id} notice={data.data.notice} titles={data.data.titles} />
        </>
      )}
    </>
  );
}
