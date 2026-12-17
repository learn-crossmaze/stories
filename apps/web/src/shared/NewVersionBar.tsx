import { useState } from 'react';

import { t } from '../strings';
import { type BuildStamp, differentBuild } from './buildInfo';
import { type NewVersionOptions, useNewVersion } from './newVersion';
import { Icon } from './ui';

/** Kept on an object so tests can watch it (jsdom can't reload). */
export const page = { reload: () => window.location.reload() };

/**
 * "A new version is ready" with Reload, at the bottom of the screen, once a newer release is published while the page
 * is open. It never reloads by itself or takes the focus: the person reloads when their work is saved. "Not now" hides
 * it until another release comes out. The words are announced politely (the live region is always there).
 */
export function NewVersionBar(options: NewVersionOptions) {
  const newer = useNewVersion(options);
  const [later, setLater] = useState<BuildStamp | null>(null);
  const show = !!newer && (!later || differentBuild(later, newer));
  return (
    <div className="update-bar-region" role="status">
      {show && (
        <div className="update-bar">
          <span className="update-bar-icon">
            <Icon name="refresh" />
          </span>
          <p className="update-bar-text">
            <strong>{t.newVersionReady}</strong>
            <span>{t.newVersionHint}</span>
          </p>
          <div className="update-bar-actions">
            <button type="button" className="btn btn-text" onClick={() => setLater(newer)}>
              {t.newVersionLater}
            </button>
            <button type="button" className="btn btn-filled" onClick={() => page.reload()}>
              {t.reload}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
