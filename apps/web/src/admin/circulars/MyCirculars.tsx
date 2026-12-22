// My employment → My circulars (docs/BRANCH_OPS.md §3): the circulars published for the person, those still to
// acknowledge first; one opened to read (its PDF too) and acknowledge, recorded with who and when. The prompt after
// signing in lists the ones waiting. Server: functions/src/circulars/mine.ts.
import { Component, type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';

import { useAuth } from '../../auth/AuthContext';
import { acknowledgeCircular, CIRCULAR_ACKNOWLEDGED_EVENT, fetchCircularPdf, type MyCircular, myCirculars, readCircular } from '../../data/circulars';
import { inUse, moduleStateAt } from '../../data/modules';
import { paths } from '../../paths';
import { viewFiles } from '../../shared/fileView';
import { when } from '../../shared/format';
import { PageTitle } from '../../shared/pageTitle';
import { reportError } from '../../shared/reportError';
import { EmptyState, ErrorState, NoOrgState, SkeletonRows } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { cc } from '../../strings/circulars';
import { Dialog, FormError, useAction } from '../components/Dialog';
import { Notice } from '../components/kit';
import { useWorkspace } from '../Workspace';
import { dayWords } from '../cash/parts';

/** One circular to read and acknowledge. */
function ReadDialog({ orgId, circularId, onClose, onAcknowledged }: { orgId: string; circularId: string; onClose: () => void; onAcknowledged: () => void }) {
  const one = useAsync(() => readCircular(orgId, circularId), [orgId, circularId]);
  const action = useAction();
  const [done, setDone] = useState(false);
  const data = one.data;
  const c = data?.circular;
  const acknowledge = () =>
    void action.run(async () => {
      await acknowledgeCircular(orgId, circularId, c!.version);
      setDone(true);
      window.dispatchEvent(new Event(CIRCULAR_ACKNOWLEDGED_EVENT));
      onAcknowledged();
    });
  return (
    <Dialog title={c?.title ?? cc.readTitle} onClose={onClose} busy={action.busy} wide>
      {one.loading && !data ? (
        <SkeletonRows rows={4} />
      ) : !data || !c ? (
        <ErrorState message={one.error ?? cc.notFound} onRetry={one.reload} />
      ) : (
        <>
          {c.withdrawn && <Notice tone="warn">{cc.withdrawnNote(c.withdrawn.reason)}</Notice>}
          {c.version > 1 && <p className="muted small">{cc.version(c.version)}</p>}
          <p className="note-text">{c.body}</p>
          {c.pdf && (
            <p>
              <button
                type="button"
                className="btn btn-outlined"
                onClick={() => void viewFiles([{ key: `circular:${c.circularId}:${c.version}`, name: c.title, load: () => fetchCircularPdf(orgId, c.circularId) }])}
              >
                {cc.openPdf} ({c.pdf.fileName})
              </button>
            </p>
          )}
          {data.acknowledgedAt ? (
            <Notice tone="ok">{cc.alreadyAcknowledged(when(data.acknowledgedAt))}</Notice>
          ) : done ? (
            <Notice tone="ok">{cc.acknowledged}</Notice>
          ) : (
            <>
              {data.earlierVersion && <Notice tone="warn">{cc.earlierAcknowledged(data.earlierVersion)}</Notice>}
              {c.ackBy && <p className="muted">{cc.dueBy(dayWords(c.ackBy))}</p>}
            </>
          )}
          <FormError error={action.error} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-outlined btn-secondary" onClick={onClose} disabled={action.busy}>
              {t.close}
            </button>
            {!data.acknowledgedAt && !done && c.status === 'PUBLISHED' && (
              <button type="button" className="btn btn-filled" disabled={action.busy} onClick={acknowledge}>
                {action.busy ? t.saving : cc.acknowledge}
              </button>
            )}
          </div>
        </>
      )}
    </Dialog>
  );
}

function Row({ c, onOpen }: { c: MyCircular; onOpen: () => void }) {
  return (
    <li>
      <span>
        <strong>{c.title}</strong>
        <span className="small muted">
          {c.publishedAt && ` · ${dayWords(c.publishedAt.slice(0, 10))}`}
          {c.replaced && ` · ${cc.replaced}`}
        </span>
        <span className="small">
          {c.acknowledgedAt ? (
            <span className="muted"> · {cc.acknowledgedOn(when(c.acknowledgedAt))}</span>
          ) : (
            c.ackBy && <span className={c.overdue ? 'field-error' : 'muted'}> · {cc.dueBy(dayWords(c.ackBy))}</span>
          )}
        </span>
      </span>
      <button type="button" className={`btn ${c.acknowledgedAt ? 'btn-text' : 'btn-filled'}`} onClick={onOpen}>
        {cc.read}
      </button>
    </li>
  );
}

export function MyCircularsPage() {
  const { org } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const orgId = org?.id ?? '';
  const list = useAsync(() => (orgId ? myCirculars(orgId) : Promise.resolve(null)), [orgId]);
  const opened = params.get('open');
  if (!org) return <NoOrgState />;
  const rows = list.data?.circulars ?? [];
  return (
    <>
      <header className="page-header">
        <PageTitle>{cc.navMine}</PageTitle>
        <p className="muted">{cc.mineIntro}</p>
      </header>
      {list.data && list.data.pending > 0 && <Notice tone="warn">{cc.toAcknowledge(list.data.pending)}</Notice>}
      {list.loading && !list.data ? (
        <SkeletonRows />
      ) : list.error && !list.data ? (
        <ErrorState message={list.error} onRetry={list.reload} />
      ) : !rows.length ? (
        <EmptyState icon="megaphone" title={cc.mineEmpty} message={cc.mineEmptyHint} />
      ) : (
        <section className="card" aria-label={cc.navMine}>
          <ul className="plain-list">
            {rows.map((c) => (
              <Row key={c.circularId} c={c} onOpen={() => setParams({ open: c.circularId })} />
            ))}
          </ul>
        </section>
      )}
      {opened && <ReadDialog orgId={orgId} circularId={opened} onClose={() => setParams({})} onAcknowledged={list.reload} />}
    </>
  );
}

/** Around the prompt, which sits outside the page's error boundary: if it fails it is reported and shows nothing. */
class Quietly extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    reportError(error, 'page', { where: 'circulars-prompt' });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * After signing in (once a session, and again when the organization changes), the circulars waiting for the person:
 * shown when there are any and no other window is open. Mounted once in the console's shell.
 */
export function CircularsPrompt() {
  return (
    <Quietly>
      <Prompt />
    </Quietly>
  );
}

function Prompt() {
  const { user } = useAuth();
  const { org, modules } = useWorkspace();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [pending, setPending] = useState(0);
  const [visible, setVisible] = useState(false);
  const asked = useRef<string | null>(null);
  const orgId = org?.id ?? null;
  const uid = user?.uid ?? null;
  // Circulars are the organization's: one switch for all of it (no branch of its own), as the server and its job follow.
  const on = !!orgId && inUse(moduleStateAt(modules, 'circulars', null));

  useEffect(() => {
    const key = `${uid}|${orgId}`;
    if (!orgId || !uid || !on || asked.current === key) return;
    asked.current = key;
    myCirculars(orgId)
      .then((r) => {
        setPending(r.pending);
        // Never over another window, nor on the page that lists them.
        setVisible(r.pending > 0 && !document.querySelector('.dialog-backdrop') && pathname !== paths.adminMyCirculars);
      })
      .catch(() => undefined);
  }, [orgId, uid, on, pathname]);

  useEffect(() => {
    const hide = () => setVisible(false);
    window.addEventListener(CIRCULAR_ACKNOWLEDGED_EVENT, hide);
    return () => window.removeEventListener(CIRCULAR_ACKNOWLEDGED_EVENT, hide);
  }, []);

  if (!visible || !pending) return null;
  return (
    <Dialog title={cc.promptTitle(pending)} onClose={() => setVisible(false)} narrow>
      <p>{cc.promptBody}</p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-outlined btn-secondary" onClick={() => setVisible(false)}>
          {cc.promptLater}
        </button>
        <button
          type="button"
          className="btn btn-filled"
          onClick={() => {
            setVisible(false);
            navigate(paths.adminMyCirculars);
          }}
        >
          {cc.promptOpen}
        </button>
      </div>
    </Dialog>
  );
}
