import { Component, type ErrorInfo, type ReactNode, useEffect, useRef } from 'react';

import { t } from '../strings';
import { reportError } from './reportError';
import { isChunkLoadError, reloadForUpdate, reloadingForUpdate } from './staleChunks';
import { Icon } from './ui';

/**
 * Around the page inside a shell (as LITMUS's CrashGuard): a page that fails to draw, or whose code can't be fetched,
 * shows a short message in its place while the menu and the top bar stay usable. The error is reported. It clears
 * itself when `resetKey` changes (another page, or the top bar's Refresh), and "Try again" draws the page afresh.
 *
 * A page's code from before a deploy is gone: that is a new version, not a fault. The page reloads once to get it
 * (staleChunks.ts, which also stops reload loops) and says so, with a Reload button if it did not.
 * The root route's RouteError still catches what fails outside the page (the shell itself).
 */
export class PageErrorBoundary extends Component<{ children: ReactNode; resetKey: string; where: string }, { error: unknown; failed: boolean }> {
  state = { error: null as unknown, failed: false };

  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const update = isChunkLoadError(error);
    // The innermost component named in React's stack: which part of the page broke.
    const component =
      info.componentStack
        ?.split('\n')
        .find((line) => line.trim())
        ?.trim() ?? '';
    reportError(error, 'page', { where: this.props.where, update, ...(component && { component }) });
    if (update) reloadForUpdate();
  }

  componentDidUpdate(previous: { resetKey: string }) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ error: null, failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <PageCrash update={isChunkLoadError(this.state.error) || reloadingForUpdate()} onRetry={() => this.setState({ error: null, failed: false })} />;
  }
}

function PageCrash({ update, onRetry }: { update: boolean; onRetry: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Focus was inside the page that is gone: it moves to the message. From the menu or the top bar, it stays there.
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) heading.current?.focus();
  }, []);
  return (
    <section className="empty-state page-crash" role="alert">
      <span className={update ? 'empty-icon' : 'empty-icon empty-icon-danger'}>
        <Icon name={update ? 'history' : 'alert'} />
      </span>
      <h1 ref={heading} tabIndex={-1}>
        {update ? t.updateTitle : t.pageCrashTitle}
      </h1>
      <p>{update ? t.updateBody : t.pageCrashBody}</p>
      <div className="row">
        {!update && (
          <button type="button" className="btn btn-filled" onClick={onRetry}>
            {t.retry}
          </button>
        )}
        <button type="button" className={update ? 'btn btn-filled' : 'btn btn-outlined'} onClick={() => window.location.reload()}>
          {t.reload}
        </button>
      </div>
    </section>
  );
}
