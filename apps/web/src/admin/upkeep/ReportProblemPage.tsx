// Report a problem (docs/FACILITY.md §1): its own menu entry for everyone on staff. What is wrong, where, a photo and how
// urgent; the branch's managers are told, and the person sees below what became of what they reported (made a task,
// set aside with the reason, fixed). Server: functions/src/upkeep (upkeep-report, upkeep-reports MINE).
import { useState } from 'react';
import { Link } from 'react-router';

import { reportProblem, type Urgency } from '../../data/upkeep';
import { paths } from '../../paths';
import { PageTitle } from '../../shared/pageTitle';
import { NoOrgState } from '../../shared/ui';
import { t } from '../../strings';
import { uk } from '../../strings/upkeep';
import { Form, FormError, TextArea, TextField, useSubmit } from '../components/Dialog';
import { NeedBranch, Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { FileField, PHOTO_ACCEPT, photoTypeOk } from '../cash/parts';
import { PriorityField } from './parts';
import { ReportTable } from './ReportsPage';

function ReportForm({ orgId, branchId, onDone }: { orgId: string; branchId: string; onDone: (r: { taskId: string; number: string }) => void }) {
  const [title, setTitle] = useState('');
  const [where, setWhere] = useState('');
  const [details, setDetails] = useState('');
  const [urgency, setUrgency] = useState<Urgency>('NORMAL');
  const [photo, setPhoto] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  // A new key empties the file field after a report.
  const [round, setRound] = useState(0);
  const errors = {
    title: title.trim().length >= 3 ? undefined : uk.titleError,
    where: where.trim().length >= 2 ? undefined : uk.whereError,
    photo: photo && !photoTypeOk(photo) ? uk.photoWrongType : undefined,
  };
  const { busy, error, issues, submit } = useSubmit(async () => {
    setTouched(true);
    if (Object.values(errors).some(Boolean)) return;
    const r = await reportProblem(orgId, branchId, { title: title.trim(), where: where.trim(), details: details.trim(), urgency }, photo);
    setTitle('');
    setWhere('');
    setDetails('');
    setUrgency('NORMAL');
    setPhoto(null);
    setTouched(false);
    setRound((n) => n + 1);
    onDone(r);
  });
  const err = (k: keyof typeof errors) => (touched ? errors[k] : undefined);
  return (
    <Form onSubmit={submit} issues={issues}>
      <div className="card">
        <TextField name="title" label={uk.title} hint={uk.titleHint} value={title} onChange={setTitle} error={err('title')} />
        <TextField name="where" label={uk.where} hint={uk.whereHint} value={where} onChange={setWhere} error={err('where')} />
        <TextArea name="details" label={uk.details} value={details} onChange={setDetails} />
        <PriorityField value={urgency} onChange={setUrgency} label={uk.urgencyLabel} />
        <FileField key={round} name="photo.content" label={uk.photo} hint={uk.photoHint} file={photo} onChange={setPhoto} error={err('photo')} accept={PHOTO_ACCEPT} />
        <FormError error={error} />
        <p>
          <button type="submit" className="btn btn-filled" disabled={busy}>
            {busy ? t.saving : uk.report}
          </button>
        </p>
      </div>
    </Form>
  );
}

function BranchReport({ orgId, branchId }: { orgId: string; branchId: string }) {
  const [done, setDone] = useState<{ taskId: string; number: string } | null>(null);
  const [round, setRound] = useState(0);
  return (
    <>
      {done && (
        <Notice tone="ok">
          {uk.reported(done.number)} <Link to={paths.opsUpkeepTask(done.taskId)}>{uk.open(done.number)}</Link>
        </Notice>
      )}
      <ReportForm
        orgId={orgId}
        branchId={branchId}
        onDone={(r) => {
          setDone(r);
          setRound((n) => n + 1);
        }}
      />
      <section className="section" aria-labelledby="my-reports">
        <h2 id="my-reports">{uk.myReports}</h2>
        <ReportTable key={round} orgId={orgId} branchId={branchId} view="MINE" label={uk.myReports} />
      </section>
    </>
  );
}

/** Report a problem: everyone on staff. */
export function ReportProblemPage() {
  const { org } = useWorkspace();
  if (!org) return <NoOrgState />;
  return (
    <>
      <header className="page-header">
        <PageTitle>{uk.reportTitle}</PageTitle>
        <p className="muted">{uk.reportIntro}</p>
      </header>
      <NeedBranch>{(branchId) => <BranchReport key={branchId} orgId={org.id} branchId={branchId} />}</NeedBranch>
    </>
  );
}
