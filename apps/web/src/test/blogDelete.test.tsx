import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Item, PostDraft } from '../data/site';
import { paths } from '../paths';
import { t } from '../strings';
import { st } from '../strings/site';

// Website → Blog, one post: Delete asks first in the app's own dialog (as every Website editor does, through
// useSiteItem in admin/website/kit.tsx), and only the red Delete in it deletes. The server is faked at the data layer.
const getSite = vi.fn();
const deleteSite = vi.fn();
vi.mock('../data/site', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../data/site')>()),
  getSite,
  deleteSite,
}));
vi.mock('../admin/Workspace', () => ({ useWorkspace: () => ({ org: { id: 'o1' }, myBranches: [] }) }));

const { AuthProvider } = await import('../auth/AuthContext');
const { PostEditorPage } = await import('../admin/website/Blog');
const { AskHost } = await import('../shared/Ask');
const { fakeAuth } = await import('./fakeAuth');

const draft: PostDraft = {
  title: 'Summer reading',
  slug: 'summer-reading',
  summary: '',
  design: 'CLASSIC',
  cover: null,
  intro: '',
  sections: [],
  quote: null,
  takeaways: [],
  books: [],
  author: { name: 'Priya', role: '' },
  branch: null,
  tags: [],
  cta: null,
  hidden: false,
};
const post: Item<PostDraft> = {
  id: 'p1',
  exists: true,
  status: 'LIVE',
  isLive: true,
  changed: false,
  liveSlug: 'summer-reading',
  liveOn: null,
  previewToken: null,
  review: null,
  updatedAt: '2026-11-12T10:00:00.000Z',
  updatedBy: 'Priya',
  publishedAt: null,
  publishedBy: null,
  canPublish: true,
  canDelete: true,
  kind: 'post',
  orgId: null,
  branchName: null,
  createdBy: 'Priya',
  draft,
};

function open() {
  render(
    <AuthProvider repo={fakeAuth({ uid: 's1', email: 's@x.in', displayName: 'Sam', emailVerified: true })}>
      <MemoryRouter initialEntries={[paths.adminWebsitePost('p1')]}>
        <Routes>
          <Route path={paths.adminWebsitePost(':postId')} element={<PostEditorPage />} />
          <Route path={paths.adminWebsiteBlog} element={<p>The blog list</p>} />
        </Routes>
        <AskHost />
      </MemoryRouter>
    </AuthProvider>,
  );
}
const question = () => screen.getByRole('dialog', { name: st.deleteTitle('Summer reading') });
const askToDelete = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: st.delete }));
  return question();
};

beforeEach(() => {
  getSite.mockReset().mockResolvedValue(post);
  deleteSite.mockReset().mockResolvedValue(undefined);
});

describe('deleting a blog post', () => {
  it('keeps the post when the question is answered Cancel or Escape, and deletes it once on Delete', async () => {
    const user = userEvent.setup();
    const browserBox = vi.spyOn(window, 'confirm');
    open();

    let asked = await askToDelete(user);
    expect(asked).toHaveTextContent(st.deleteConfirm);
    // Deleting can't be undone: the question starts on Cancel, so Enter alone deletes nothing.
    expect(within(asked).getByRole('button', { name: t.cancel })).toHaveFocus();
    await user.click(within(asked).getByRole('button', { name: t.cancel }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await askToDelete(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deleteSite).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { level: 1, name: 'Summer reading' })).toBeInTheDocument();

    asked = await askToDelete(user);
    await user.click(within(asked).getByRole('button', { name: st.delete }));
    expect(await screen.findByText('The blog list')).toBeInTheDocument();
    await waitFor(() => expect(deleteSite).toHaveBeenCalledOnce());
    expect(deleteSite).toHaveBeenCalledWith('post', 'p1');
    expect(browserBox).not.toHaveBeenCalled();
  });
});
