import { RouteError } from './RouteError';
/**
 * Lightweight anonymous shell.
 *
 * Visitors to `/welcome` — including returning users with stored credentials —
 * and fresh visitors to `/`, docs, and legal pages must not pay for account
 * crypto, sync, realtime, or the authenticated application. Auth links use
 * normal navigation so the next load selects AppRoot.
 */
import { isContextTask } from './entryKind';
import { lazy, Suspense, useSyncExternalStore } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { LandingScreen } from '@/screens/public/LandingScreen';
import { DocsScreen } from '@/screens/public/DocsScreen';
import { PrivacyScreen, TermsScreen } from '@/screens/legal/PublicLegalScreen';
import { ThemeProvider } from '@/ui/theme';
import { PwaInstallPrompt } from './PwaInstallPrompt';

// B-701: the share-link viewer pulls in the transcript renderer; keep it out of the landing chunk.
const SharedLinkScreen = lazy(() => import('@/screens/public/SharedLinkScreen').then((m) => ({ default: m.SharedLinkScreen })));
// B-994: public artifact links; the viewer and its sandbox frame load only here.
const ArtifactPublicScreen = lazy(() => import('@/screens/public/ArtifactPublicScreen').then((m) => ({ default: m.ArtifactPublicScreen })));

const publicRouter = createBrowserRouter(
  [{ errorElement: <RouteError />, children: [
    { path: '/', element: <LandingScreen /> },
    { path: '/welcome', element: <LandingScreen /> },
    { path: '/docs', element: <DocsScreen /> },
    { path: '/docs/:slug', element: <DocsScreen /> },
    { path: '/privacy', element: <PrivacyScreen /> },
    { path: '/terms', element: <TermsScreen /> },
    { path: '/s/:linkId', element: <Suspense fallback={null}><SharedLinkScreen /></Suspense> },
    { path: '/a/:linkId', element: <Suspense fallback={null}><ArtifactPublicScreen /></Suspense> },
  ] }],
  { basename: import.meta.env.BASE_URL.replace(/\/$/, '') || '/' },
);

export function PublicRoot() {
  const readingGuide = useSyncExternalStore(publicRouter.subscribe, () =>
    isContextTask(publicRouter.state.location.pathname));
  return (
    <ThemeProvider>
      <RouterProvider router={publicRouter} />
      {/* B-701 / B-994: a share-link viewer came to read one conversation or artifact, not to install the app. */}
      {!/^\/[sa]\//.test(window.location.pathname) && !readingGuide && <PwaInstallPrompt />}
    </ThemeProvider>
  );
}
