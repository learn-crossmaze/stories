import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router';

import { paths } from '../../paths';
import { Dialog } from '../../shared/Dialog';
import { ErrorState, Icon } from '../../shared/ui';
import { useAsync } from '../../shared/useAsync';
import { t } from '../../strings';
import { hp } from '../../strings/help';
import { useWorkspace } from '../Workspace';
import { GuideView } from './GuideView';
import { guideForPath, guideOn } from './match';

// "Help for this page" in the top bar (docs/HELP.md): opens the guide for the page on screen, found from the help
// index by the page's address. The guides themselves load only when someone opens one.

export function HelpButton() {
  const { pathname } = useLocation();
  const { moduleState } = useWorkspace();
  const [open, setOpen] = useState(false);
  const found = guideForPath(pathname);
  const entry = found && guideOn(found, moduleState) ? found : undefined;
  const close = () => setOpen(false);
  return (
    <>
      <button type="button" className="icon-button help-button" aria-label={hp.pageHelp} title={hp.pageHelp} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="help" />
      </button>
      {/* Beside the page like any page's dialog, not inside the sticky header (as Quick find). */}
      {open &&
        createPortal(
          <Dialog title={entry ? entry.title : hp.pageHelp} subtitle={entry ? hp.pageHelp : undefined} onClose={close} wide>
            {entry ? <PageGuide guideKey={entry.key} /> : <p>{hp.pageHelpNone}</p>}
            <div className="dialog-actions">
              <Link to={entry ? paths.adminHelpGuide(entry.key) : paths.adminHelp} className="btn btn-outlined" onClick={close}>
                {entry ? hp.openInHelp : hp.allGuides}
              </Link>
              <button type="button" className="btn btn-filled" onClick={close}>
                {t.close}
              </button>
            </div>
          </Dialog>,
          document.querySelector('.admin') ?? document.body,
        )}
    </>
  );
}

function PageGuide({ guideKey }: { guideKey: string }) {
  const { data: guide, error, loading, reload } = useAsync(() => import('../../help/guides').then((m) => m.guideByKey(guideKey) ?? null), [guideKey]);
  if (loading)
    return (
      <p className="muted" role="status">
        {hp.loadingGuide}
      </p>
    );
  if (error || !guide) return <ErrorState message={error ?? hp.guideFailed} onRetry={reload} />;
  return <GuideView guide={guide} level={3} />;
}
