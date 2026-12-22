import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 2026-12-22 (review of D95): the organisation's Master Control settings reach screens already open. A save in Master
// Control makes every screen holding them (the menu above all) read them again, and a failed read is tried again
// rather than leaving the standard values for the whole session.
const store = vi.hoisted(() => ({ getDoc: vi.fn(), command: vi.fn() }));

vi.mock('firebase/firestore', async (importOriginal) => ({ ...(await importOriginal<typeof import('firebase/firestore')>()), doc: () => ({}), getDoc: store.getDoc }));
vi.mock('../data/services', () => ({ services: () => ({ db: {}, fns: {} }) }));
vi.mock('../data/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../data/api')>()), command: store.command }));
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1', name: 'StoryMaze' } }) }));

const { CONTROL_RETRY_MS, useControl } = await import('../admin/useControl');
const { saveControl } = await import('../data/control');
const { clear: forgetCached } = await import('../shared/asyncCache');

function Links() {
  const c = useControl();
  return <p>{c.links.map((l) => l.name).join(', ') || 'none'}</p>;
}
const stored = (links: { name: string; url: string }[]) => ({ data: () => ({ externalApps: { links } }) });

beforeEach(() => {
  cleanup();
  forgetCached();
  store.getDoc.mockReset();
  store.command.mockReset().mockResolvedValue({ section: 'externalApps', branchId: null, values: {}, version: 1 });
});
afterEach(() => vi.useRealTimers());

describe('useControl', () => {
  it('reads the settings again after a save in Master Control, on screens already open', async () => {
    store.getDoc.mockResolvedValueOnce(stored([])).mockResolvedValueOnce(stored([{ name: 'Mail', url: 'https://mail.example.com' }]));
    render(<Links />);
    expect(await screen.findByText('none')).toBeInTheDocument();
    await act(() => saveControl({ orgId: 'o1', section: 'externalApps', branchId: null, values: { links: [] }, reset: [], expectedVersion: 0 }));
    expect(await screen.findByText('Mail')).toBeInTheDocument();
    expect(store.getDoc).toHaveBeenCalledTimes(2);
  });

  it('tries a failed read again a while later', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    store.getDoc.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(stored([{ name: 'Drive', url: 'https://drive.example.com' }]));
    render(<Links />);
    // The standard values meanwhile.
    expect(await screen.findByText('none')).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CONTROL_RETRY_MS);
    });
    expect(await screen.findByText('Drive')).toBeInTheDocument();
  });
});
