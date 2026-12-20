import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { MultiPick } from '../admin/components/Dialog';
import { OfflineBanner } from '../admin/components/OfflineBanner';
import { Dialog, DialogActions, useBusyReport, useSubmit } from '../shared/Dialog';
import { t } from '../strings';

// Pieces of the staff console: a dialog that can't be closed while it saves, the banner that says the connection
// is gone, and a long pick list that says it shows only some.

describe('a dialog while it saves', () => {
  function Saving({ onClose, finish }: { onClose: () => void; finish: Promise<void> }) {
    const { busy, submit } = useSubmit(() => finish);
    return (
      <Dialog title="Edit plan" onClose={onClose} busy={busy}>
        <form onSubmit={submit}>
          <input aria-label="Name" />
          <DialogActions busy={busy} submitLabel="Save" onCancel={onClose} />
        </form>
      </Dialog>
    );
  }

  it('ignores Escape and a click outside until the save has ended, then closes on them again', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    let done = () => {};
    const finish = new Promise<void>((r) => (done = r));
    render(<Saving onClose={closed} finish={finish} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: t.cancel })).toBeDisabled();

    await user.keyboard('{Escape}');
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    expect(closed).not.toHaveBeenCalled();

    await act(async () => done());
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-busy');
    await user.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it('is held by a form of its own inside it that reports its saving', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    let done = () => {};
    const finish = new Promise<void>((r) => (done = r));
    function Form({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
      const { busy, submit } = useSubmit(() => finish);
      useBusyReport(busy, onBusyChange);
      return (
        <form onSubmit={submit}>
          <DialogActions busy={busy} submitLabel="Report" onCancel={closed} />
        </form>
      );
    }
    function Outer() {
      const [saving, setSaving] = useState(false);
      return (
        <Dialog title="How did it go" onClose={closed} busy={saving}>
          <Form onBusyChange={setSaving} />
        </Dialog>
      );
    }
    render(<Outer />);
    await user.click(screen.getByRole('button', { name: 'Report' }));
    await user.keyboard('{Escape}');
    expect(closed).not.toHaveBeenCalled();
    await act(async () => done());
    await user.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('closes as before when nothing says it is busy (callers that pass no `busy`)', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    render(
      <Dialog title="Card" onClose={closed}>
        <button type="button">Print</button>
      </Dialog>,
    );
    await user.keyboard('{Escape}');
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe('the offline banner', () => {
  const setOnline = (online: boolean) => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
    act(() => {
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    });
  };

  it('shows while the browser has no connection, and goes when it is back', () => {
    render(<OfflineBanner />);
    expect(screen.queryByText(t.offlineBanner)).toBeNull();
    setOnline(false);
    expect(screen.getByRole('status')).toHaveTextContent(t.offlineBanner);
    setOnline(true);
    expect(screen.queryByText(t.offlineBanner)).toBeNull();
  });
});

describe('a long pick list', () => {
  const options = Array.from({ length: 75 }, (_, i) => ({ value: `b${i + 1}`, label: `Branch ${String(i + 1).padStart(2, '0')}` }));

  it('says how many it shows of how many, and the hint goes once the filter narrows them', async () => {
    const user = userEvent.setup();
    render(<MultiPick legend="Branches" options={options} value={[]} onChange={() => undefined} />);
    expect(screen.getAllByRole('checkbox')).toHaveLength(60);
    expect(screen.getByText(t.pickShowing(60, 75))).toBeInTheDocument();
    const filter = screen.getByRole('textbox', { name: `Branches: ${t.filterPlaceholder}` });
    expect(filter).toHaveAccessibleDescription(t.pickShowing(60, 75));
    await user.type(filter, 'Branch 7');
    expect(screen.getAllByRole('checkbox')).toHaveLength(6);
    expect(screen.queryByText(t.pickShowing(60, 75), { exact: false })).toBeNull();
  });
});
