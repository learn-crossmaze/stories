import { lazy } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';

import { useAuth } from './auth/AuthContext';
import { SecondStepGate } from './auth/SecondStep';
import { MemberShell } from './member/MemberShell';
import { SignInPage } from './public/SignIn';
import { memberRedirect, paths } from './paths';
import { RouteError } from './shared/RouteError';
import { t } from './strings';

// The member area, built on its own (memberMain.tsx) and served by the website at /account (docs/SITE.md).
// Pages load on first visit; the staff console isn't part of this build.
const HomePage = lazy(() => import('./member/HomePage').then((m) => ({ default: m.HomePage })));
const ExplorePage = lazy(() => import('./member/ExplorePage').then((m) => ({ default: m.ExplorePage })));
const MyBooksPage = lazy(() => import('./member/MyBooksPage').then((m) => ({ default: m.MyBooksPage })));
const MembershipPage = lazy(() => import('./member/MembershipPage').then((m) => ({ default: m.MembershipPage })));
const ProfilePage = lazy(() => import('./member/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const PhotosPage = lazy(() => import('./member/Photos').then((m) => ({ default: m.PhotosPage })));
const PhotoAlbumPage = lazy(() => import('./member/Photos').then((m) => ({ default: m.PhotoAlbumPage })));
const ShopPage = lazy(() => import('./member/Shop').then((m) => ({ default: m.ShopPage })));

/** Everyone in the member area is a reader: signed out → sign-in (then back to the page they asked for), signed in → their account. Staff may use it too. */
function MemberGate() {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  if (user === undefined) return <p className="loading">{t.loading}</p>;
  const target = memberRedirect(user !== null, pathname, search);
  return target ? <Navigate to={target} replace /> : <Outlet />;
}

export const memberRoutes = [
  {
    element: <MemberGate />,
    errorElement: <RouteError />,
    children: [
      // The website is the same site (the member area is served at /account): its home is "/".
      { path: paths.signIn, element: <SignInPage staff={false} websiteUrl="/" /> },
      {
        // Staff whose roles ask for the second sign-in step pass it here too (auth/SecondStep.tsx).
        element: (
          <SecondStepGate>
            <MemberShell />
          </SecondStepGate>
        ),
        children: [
          { path: paths.home, element: <HomePage /> },
          { path: paths.explore, element: <ExplorePage /> },
          { path: paths.myBooks, element: <MyBooksPage /> },
          { path: paths.membership, element: <MembershipPage /> },
          { path: paths.profile, element: <ProfilePage /> },
          { path: paths.photos, element: <PhotosPage /> },
          { path: paths.photoAlbum(':albumId'), element: <PhotoAlbumPage /> },
          { path: paths.shop, element: <ShopPage /> },
        ],
      },
      { path: '*', element: <Navigate to={paths.home} replace /> },
    ],
  },
];
