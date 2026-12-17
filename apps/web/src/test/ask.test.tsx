import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AskHost, confirmAsk } from '../shared/Ask';
import { Dialog } from '../shared/Dialog';
import { type ErrorReport, setErrorSink } from '../shared/reportError';
import { t } from '../strings';

// Questions asked in the app's own dialog (shared/Ask.tsx), never the browser's confirm, alert or prompt box.

/** A button that asks, and shows the answer. */
function Asker({ danger = false }: { danger?: boolean }) {
  const [answer, setAnswer] = useState('none');
  return (
    <>
      <button type="button" onClick={() => void confirmAsk({ title: 'Delete the shelf?', message: 'Its books stay.', confirmLabel: 'Delete', danger }).then((yes) => setAnswer(String(yes)))}>
        Ask
      </button>
      <output>{answer}</output>
    </>
  );
}
const answer = () => screen.getByRole('status').textContent;

let reports: ErrorReport[] = [];
let restore: ReturnType<typeof setErrorSink>;
beforeEach(() => {
  reports = [];
  restore = setErrorSink((r) => reports.push(r));
});
afterEach(() => setErrorSink(restore));

describe('asking in the app', () => {
  it('asks with a title, a message and buttons that say what they do; yes resolves true', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Asker />
        <AskHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    const question = screen.getByRole('dialog', { name: 'Delete the shelf?' });
    expect(question).toHaveAttribute('aria-modal', 'true');
    expect(question).toHaveTextContent('Its books stay.');
    // Not a risky one: focus starts on the yes button, so Enter answers.
    expect(within(question).getByRole('button', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(answer()).toBe('true'));
    // Focus is back on what asked.
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus();
  });

  it('a risky question starts on Cancel, in red; Escape and the close button answer no', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Asker danger />
        <AskHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    let question = screen.getByRole('dialog', { name: 'Delete the shelf?' });
    expect(within(question).getByRole('button', { name: t.cancel })).toHaveFocus();
    expect(within(question).getByRole('button', { name: 'Delete' })).toHaveClass('btn-danger');
    // Tab stays inside the question.
    await user.tab();
    expect(within(question).getByRole('button', { name: 'Delete' })).toHaveFocus();
    await user.tab();
    expect(within(question).getByRole('button', { name: t.closeDialog })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(answer()).toBe('false'));
    expect(screen.queryByRole('dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Ask' }));
    question = screen.getByRole('dialog', { name: 'Delete the shelf?' });
    await user.click(within(question).getByRole('button', { name: t.closeDialog }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(answer()).toBe('false');
  });

  it('asked over an open dialog, Escape answers the question alone', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    function Editor() {
      return (
        <Dialog title="Edit the shelf" onClose={closed}>
          <input aria-label="Shelf name" />
          <Asker />
        </Dialog>
      );
    }
    render(
      <>
        <Editor />
        <AskHost />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Ask' }));
    expect(screen.getByRole('dialog', { name: 'Delete the shelf?' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(answer()).toBe('false'));
    expect(closed).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Edit the shelf' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveFocus();
    // Now it is the newest again: Escape closes it.
    await user.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledOnce();
  });

  it('answers no to what is still open when the page changes, or when the host goes', async () => {
    const results: boolean[] = [];
    const { rerender, unmount } = render(<AskHost resetKey="/a" />);
    act(() => {
      void confirmAsk({ title: 'First?' }).then((yes) => results.push(yes));
    });
    expect(screen.getByRole('dialog', { name: 'First?' })).toBeInTheDocument();
    // The default labels.
    expect(screen.getByRole('button', { name: t.askYes })).toBeInTheDocument();
    rerender(<AskHost resetKey="/b" />);
    await waitFor(() => expect(results).toEqual([false]));
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => {
      void confirmAsk({ title: 'Second?' }).then((yes) => results.push(yes));
    });
    unmount();
    await waitFor(() => expect(results).toEqual([false, false]));
  });

  it('answers no, and reports it, when nothing is mounted to ask with', async () => {
    const browserBox = vi.spyOn(window, 'confirm');
    await expect(confirmAsk({ title: 'Anyone there?' })).resolves.toBe(false);
    expect(browserBox).not.toHaveBeenCalled();
    expect(reports.at(-1)).toMatchObject({ source: 'ask', context: { title: 'Anyone there?' } });
  });
});

describe('no browser boxes', () => {
  // Every file of the app, as text (tests excepted): a confirm(), alert() or prompt() call is the browser's own box.
  const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../test/**'], { query: '?raw', import: 'default', eager: true });

  it('reads the app', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it('never opens the browser’s confirm, alert or prompt box', () => {
    const calls = Object.entries(sources).flatMap(([file, text]) =>
      text
        .split('\n')
        .map((line, i) => ({ file, line: i + 1, text: line.trim() }))
        .filter(({ text }) => /(?:^|[^.\w])(?:window\.)?(?:confirm|alert|prompt)\(/.test(text) && !text.startsWith('//') && !text.startsWith('*')),
    );
    expect(calls).toEqual([]);
  });
});
