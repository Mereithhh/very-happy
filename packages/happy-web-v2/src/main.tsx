// B-825: before any Zod schema exists (see the module).
import './zodJitless';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { hasTransientDraft } from './app/draftFlush';

import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';

// B-289: warm the terminal's monospace face at boot so that by the time any web
// terminal opens, xterm measures its cell width from the real font (not a
// fallback) — otherwise the first size sent to the daemon is wrong and Claude
// boots at a width that freezes narrow content into scrollback. Best-effort;
// the terminal open also waits on it (awaitTerminalFont) as the real guarantee.
try { (document as unknown as { fonts?: { load?: (q: string) => unknown } }).fonts?.load?.("13px 'IBM Plex Mono'"); } catch { /* no-op */ }

import './styles/tokens.css';
import './styles/base.css';
import './styles/surfaces.css';
import './styles/dialog.css';
// B-582: the device's 对话字号 lands on <html> before the first render.
import { installChatTextSize } from './ui/chatTextSize';
installChatTextSize();
// B-728: focus rings follow the last input modality (keyboard vs pointer).
import { installInputModality } from './app/inputModality';
installInputModality();
// B-797: --app-h clamped to the visible height; iOS keyboard → --vv-h / --vv-top.
import { installViewportVars } from './app/viewportVars';
installViewportVars();
import { installPasteCapture } from './utils/pasteCapture';
// First paste listener of the app: snapshot pasted text before anything can
// see the pasteboard change (Wispr Flow; see utils/pasteCapture).
installPasteCapture();

// B-715: note whether this load is a deep link before presenceBoot strips its marker.
import './app/entryKind';
// B-567: presence input listeners from the first tap (cold start), and the
// push-click marker consumed before the router reads the URL.
import './app/presenceBoot';
import { installPwaPromptCapture } from './app/pwaInstallCapture.ts';
import { installChunkRecovery } from './app/chunkRecovery';
import { startSessionListPrefetch } from './sync/sessionListPrefetch';
import { ChunkFailure } from './app/ChunkFailure';
import { flushPendingDrafts } from './app/draftFlush';
import { checkForUpdateAfterReconnect, installStaleBundleReload, reloadForUpdate, recoverChunkLoad } from './app/staleBundleReload.ts';
import { installSwUpdateReload } from './app/swUpdateReload';
import { shouldUsePublicRoot } from './app/rootSelection.ts';
import { applyBrandToDocument, BRAND } from './app/brand.ts';
import { dismissPrepaintSplash } from './app/prepaintSplash.ts';
import { languageReady } from './text';

// Capture Chrome's one-shot install event before the public/authenticated root
// and their lazy chunks load. PwaInstallPrompt consumes the retained event.
installPwaPromptCapture();

// Register natively. Workbox window's autoUpdate client also calls reload
// on activation, bypassing both the update prompt and the draft flush.
installSwUpdateReload({
  container: navigator.serviceWorker,
  controlledAtBoot: Boolean(navigator.serviceWorker?.controller),
  defer: () => hasTransientDraft() || (!document.hidden && Boolean(localStorage.getItem('auth_credentials'))),
  onDeferred: checkForUpdateAfterReconnect,
  reload: reloadForUpdate,
});
if (import.meta.env.PROD && navigator.serviceWorker) {
  void navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js')
    .then(registration => registration.update())
    .catch(error => console.warn('[pwa] service worker registration or update failed', error));
}

// Mobile browsers can freeze a page before its debounce fires. Never restore
// account drafts after logout (credentials and the draft store are purged).
const flushSignedIn = () => {
  if (localStorage.getItem('auth_credentials')) flushPendingDrafts();
};
window.addEventListener('pagehide', flushSignedIn);
document.addEventListener('visibilitychange', () => { if (document.hidden) flushSignedIn(); });

// Do not suppress the failed import: React/router must render its recoverable
// boundary instead of receiving undefined from Vite's import wrapper.
installChunkRecovery(window, flushPendingDrafts, recoverChunkLoad);

installStaleBundleReload();

const root = document.getElementById('root');
if (!root) throw new Error('#root not found');

const hasStoredCredentials = Boolean(localStorage.getItem('auth_credentials'));
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');
const routePath = basePath && window.location.pathname.startsWith(basePath)
  ? window.location.pathname.slice(basePath.length) || '/'
  : window.location.pathname;
applyBrandToDocument(BRAND);
const usePublicRoot = shouldUsePublicRoot(routePath, hasStoredCredentials, BRAND.landingEnabled);

// B-823 (B-816 Q4): a signed-in boot asks for the session list now, while the
// startup chunks still load; the first fetchSessions adopts this request.
if (!usePublicRoot) startSessionListPrefetch();

// This boundary is the anonymous performance contract: public visitors never
// import account crypto, sync, realtime, or the authenticated application shell.
const rootModule = usePublicRoot
  ? import('./app/PublicRoot.tsx').then((m) => m.PublicRoot)
  : import('./app/AppRoot.tsx').then((m) => m.AppRoot);

// B-823: the viewer's language is its own chunk now, fetched alongside the
// root; the first frame waits for both so it never flashes English.
void Promise.all([rootModule, languageReady]).then(([RootComponent]) => {
  createRoot(root).render(
    <StrictMode>
      <RootComponent />
    </StrictMode>,
  );

  // Public pages have no async account bootstrap. AppRoot owns the
  // authenticated handoff after credentials + persisted sync are restored.
  if (usePublicRoot) dismissPrepaintSplash();
}).catch((error: unknown) => {
  createRoot(root).render(<ChunkFailure error={error} />);
});
