import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import { BulkMenu, ChooseAll, MoreMenu, useRowChoice, type MenuAction } from '../admin/components/ActionMenu';
import { rc } from '../strings/records';

// The page-actions menus (docs/UI.md, Page actions): a menu button reached and used with the keyboard alone, whose
// items a screen reader hears with their state, and whose unusable items stay listed with why.

function page(node: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={['/here']}>
      <Routes>
        <Route path="/here" element={node} />
        <Route path="/desk" element={<p>The desk</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('the More menu', () => {
  const actions = (onSelect = vi.fn()): MenuAction[] => [
    { key: 'card', label: 'ID card', onSelect },
    { key: 'desk', label: 'Issue / return', to: '/desk', disabledReason: rc.notAtBranch },
    { key: 'close', label: 'Close membership', onSelect, danger: true },
  ];

  it('is a menu button that names what it is for, closed until pressed', () => {
    page(<MoreMenu what="Asha Rao" actions={actions()} />);
    const button = screen.getByRole('button', { name: rc.moreFor('Asha Rao') });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opens on Down to its first item, moves with the arrows, Home and End, and Escape returns to the button', async () => {
    const user = userEvent.setup();
    page(<MoreMenu what="Asha Rao" actions={actions()} />);
    const button = screen.getByRole('button', { name: rc.moreFor('Asha Rao') });
    button.focus();
    await user.keyboard('{ArrowDown}');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['ID card', `Issue / return${rc.notAtBranch}`, 'Close membership']);
    expect(items[0]).toHaveFocus();
    // A greyed-out item is still reached, so its reason is heard.
    await user.keyboard('{ArrowDown}');
    expect(items[1]).toHaveFocus();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(items[0]).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(items[2]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(items[0]).toHaveFocus();
    await user.keyboard('{End}');
    expect(items[2]).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();
    // Up opens it on the last item.
    await user.keyboard('{ArrowUp}');
    expect(screen.getAllByRole('menuitem')[2]).toHaveFocus();
  });

  it('lists an action that cannot be used now, with its reason in words, and does nothing when it is chosen', async () => {
    const user = userEvent.setup();
    page(<MoreMenu what="Asha Rao" actions={actions()} />);
    await user.click(screen.getByRole('button', { name: rc.moreFor('Asha Rao') }));
    const desk = screen.getByRole('menuitem', { name: /Issue \/ return/ });
    expect(desk).toHaveAttribute('aria-disabled', 'true');
    expect(desk).toHaveAccessibleDescription(rc.notAtBranch);
    // Not a link while it can't be used.
    expect(desk.tagName).toBe('BUTTON');
    await user.click(desk);
    expect(screen.queryByText('The desk')).toBeNull();
    expect(screen.getByRole('menu')).toBeVisible();
  });

  it('runs an action with Enter and gives the focus back to the button; a link goes to its page', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { unmount } = page(<MoreMenu what="Asha Rao" actions={actions(onSelect)} />);
    const button = screen.getByRole('button', { name: rc.moreFor('Asha Rao') });
    button.focus();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();
    // The danger item says so with its colour, not only its words.
    await user.click(button);
    expect(screen.getByRole('menuitem', { name: 'Close membership' })).toHaveClass('danger');
    unmount();

    page(<MoreMenu what="Asha Rao" actions={[{ key: 'desk', label: 'Issue / return', to: '/desk' }]} />);
    await user.click(screen.getByRole('button', { name: rc.moreFor('Asha Rao') }));
    await user.click(screen.getByRole('menuitem', { name: 'Issue / return' }));
    expect(screen.getByText('The desk')).toBeInTheDocument();
  });

  it('closes on a click outside and on Tab', async () => {
    const user = userEvent.setup();
    page(
      <>
        <MoreMenu what="Asha Rao" actions={actions()} />
        <button type="button">Elsewhere</button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: rc.moreFor('Asha Rao') }));
    expect(screen.getByRole('menu')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('menu')).toBeNull();
    await user.click(screen.getByRole('button', { name: rc.moreFor('Asha Rao') }));
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('is not shown when the person may use none of it', () => {
    page(<MoreMenu what="Asha Rao" actions={[]} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('the Bulk actions menu', () => {
  it('says how many rows are chosen, and with none chosen lists each action with what it needs', async () => {
    const user = userEvent.setup();
    const cards = vi.fn();
    const everyone = vi.fn();
    const { rerender } = page(
      <BulkMenu count={0} noneChosen={rc.noneMembers} actions={[{ key: 'cards', label: rc.idCards, onSelect: cards }]} listActions={[{ key: 'all', label: rc.idCardsListed, onSelect: everyone }]} />,
    );
    await user.click(screen.getByRole('button', { name: rc.bulk }));
    const chosenOnly = screen.getByRole('menuitem', { name: new RegExp(rc.idCards.replace(/[()]/g, '\\$&')) });
    expect(chosenOnly).toHaveAttribute('aria-disabled', 'true');
    expect(chosenOnly).toHaveAccessibleDescription(rc.noneMembers);
    await user.click(chosenOnly);
    expect(cards).not.toHaveBeenCalled();
    // What works on the whole list needs no choice.
    await user.click(screen.getByRole('menuitem', { name: rc.idCardsListed }));
    expect(everyone).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter>
        <BulkMenu count={3} noneChosen={rc.noneMembers} actions={[{ key: 'cards', label: rc.idCards, onSelect: cards }]} />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', { name: rc.bulkCount(3) }));
    const usable = screen.getByRole('menuitem', { name: rc.idCards });
    expect(usable).not.toHaveAttribute('aria-disabled');
    await user.click(usable);
    expect(cards).toHaveBeenCalledTimes(1);
  });

  it('keeps an action’s own reason once rows are chosen', async () => {
    const user = userEvent.setup();
    page(<BulkMenu count={2} noneChosen={rc.noneMembers} actions={[{ key: 'cards', label: rc.idCards, disabledReason: rc.onlyActive }]} />);
    await user.click(screen.getByRole('button', { name: rc.bulkCount(2) }));
    expect(screen.getByRole('menuitem', { name: new RegExp(rc.idCards.replace(/[()]/g, '\\$&')) })).toHaveAccessibleDescription(rc.onlyActive);
  });
});

describe('choosing rows', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('chooses one, all shown and none, keeps the list’s order, and shows a mixed state', async () => {
    const { result, rerender } = renderHook(({ list }) => useRowChoice(list), { initialProps: { list: rows } });
    act(() => result.current.toggle('c'));
    act(() => result.current.toggle('a'));
    expect(result.current.rows.map((r) => r.id)).toEqual(['a', 'c']);
    expect(result.current.some).toBe(true);
    expect(result.current.all).toBe(false);
    act(() => result.current.toggleAll());
    expect(result.current.all).toBe(true);
    act(() => result.current.toggleAll());
    expect(result.current.rows).toEqual([]);
    // A choice is kept by id while the list changes, and counts only the rows still shown.
    act(() => result.current.toggle('b'));
    rerender({ list: [{ id: 'a' }, { id: 'c' }] });
    expect(result.current.rows).toEqual([]);
    expect(result.current.has('b')).toBe(true);
    act(() => result.current.clear());
    expect(result.current.has('b')).toBe(false);

    const user = userEvent.setup();
    const toggleAll = vi.fn();
    const { rerender: again } = render(<ChooseAll choice={{ all: false, some: true, toggleAll }} label={rc.chooseAllShown} />);
    const box = screen.getByRole('checkbox', { name: rc.chooseAllShown });
    expect((box as HTMLInputElement).indeterminate).toBe(true);
    await user.click(box);
    expect(toggleAll).toHaveBeenCalledTimes(1);
    again(<ChooseAll choice={{ all: true, some: false, toggleAll }} label={rc.chooseAllShown} />);
    expect((box as HTMLInputElement).indeterminate).toBe(false);
    expect(box).toBeChecked();
  });
});
