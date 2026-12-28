import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Link, Outlet, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';

import { Dialog } from '../admin/components/Dialog';
import { isGroup, MENU, navItemFor } from '../admin/nav';
import { useRouteFocus } from '../shared/useRouteFocus';
import { t } from '../strings';

describe('dialog', () => {
  it('keeps Tab inside the dialog and closes on Escape', async () => {
    const user = userEvent.setup();
    let closed = false;
    render(
      <>
        <button type="button">Outside</button>
        <Dialog title="Edit" onClose={() => (closed = true)}>
          <input aria-label="Name" />
          <button type="button">Save</button>
        </Dialog>
      </>,
    );
    // Focus starts on the body's first control, not on the close button in the header.
    expect(screen.getByLabelText('Name')).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    // From the last control Tab wraps to the first one in the dialog: the header's close button.
    await user.tab();
    expect(screen.getByRole('button', { name: t.closeDialog })).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText('Name')).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: t.closeDialog })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(closed).toBe(true);
  });

  it('closes with its close button, but not while busy', async () => {
    const user = userEvent.setup();
    let closed = 0;
    const view = render(
      <Dialog title="Edit" subtitle="One line about it" onClose={() => closed++} busy>
        <input aria-label="Name" />
      </Dialog>,
    );
    expect(screen.getByText('One line about it')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.closeDialog })).toBeDisabled();
    view.rerender(
      <Dialog title="Edit" onClose={() => closed++}>
        <input aria-label="Name" />
      </Dialog>,
    );
    await user.click(screen.getByRole('button', { name: t.closeDialog }));
    expect(closed).toBe(1);
  });
});

function Frame() {
  useRouteFocus('main');
  return (
    <>
      <Link to="/b">Go to B</Link>
      <main id="main">
        <Outlet />
      </main>
    </>
  );
}

describe('route focus', () => {
  it('names the tab after the page and moves focus to its heading after navigating', async () => {
    const user = userEvent.setup();
    const router = createMemoryRouter(
      [
        {
          element: <Frame />,
          children: [
            { path: '/a', element: <h1>Page A</h1> },
            { path: '/b', element: <h1>Page B</h1> },
          ],
        },
      ],
      { initialEntries: ['/a'] },
    );
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(document.title).toBe('Page A · StoryMaze'));
    expect(screen.getByRole('heading', { name: 'Page A' })).not.toHaveFocus();
    await user.click(screen.getByRole('link', { name: 'Go to B' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page B' })).toHaveFocus());
    expect(document.title).toBe('Page B · StoryMaze');
  });
});

describe('menu', () => {
  it('gives every entry its own icon, and nests one level at most', () => {
    const icons = MENU.map((e) => e.icon);
    expect(new Set(icons).size).toBe(icons.length);
    for (const e of MENU) if (isGroup(e)) expect(e.items.every((i) => !isGroup(i as never))).toBe(true);
  });

  it('finds the menu item for detail pages and view homes', () => {
    expect(navItemFor('/ops/members/abc')?.label).toBe('Members');
    // 2026-12-24: Employees' first tab is People (as LITMUS), beside ID cards.
    expect(navItemFor('/admin/people/x1')?.label).toBe('People');
    expect(navItemFor('/admin/id-cards')?.label).toBe('ID cards');
    expect(navItemFor('/admin')?.label).toBe('Dashboard');
    expect(navItemFor('/me')?.label).toBe('My profile');
    expect(navItemFor('/website/blog/p1')?.label).toBe('Blog');
    expect(navItemFor('/admin/settings/leave')?.label).toBe('Leave types');
  });
});
