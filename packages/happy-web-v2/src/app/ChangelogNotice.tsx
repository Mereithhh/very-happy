import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, ArrowRight, Check, Clipboard, PackageOpen, Sparkles, X } from 'lucide-react';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines } from '@/sync/storage';
import { useToast } from '@/ui';
import { cliUpdateInstallCommand } from './cliUpdatePolicy';
import {
  type ChangelogRelease,
  changelogCliNotices,
  changelogCliTarget,
} from './changelogRelease';
import { changelogAutoAction, changelogPages, pageReleaseIds, pendingChangelogCliTarget, type ChangelogPage } from './changelogPager';
import { changelogAutoShownThisVisit, changelogReadState, currentPendingChangelog, hasUnsurfacedChangelog, markChangelogReleasesRead, noteChangelogAutoShown, noteChangelogClosed, noteChangelogOpened, noteChangelogSurfaced, onChangelogOpenRequest, reviveChangelogHint, showChangelogHint, usePendingChangelog } from './changelogReadStore';
import { enteredByDeepLink } from './entryKind';
import { userHasInteracted } from './afterFirstScreen';
import './changelogNotice.css';
import { BRAND } from './brand';
import { ChangelogHighlights, ChangelogShotImage } from './ChangelogHighlights';
import { MajorBadge } from './MajorBadge';
import { ChangelogHintBar } from './ChangelogHintBar';
import { OVERLAY_PRIORITY, useOverlayHeldAbove, useOverlayTurn } from './overlayQueue';

const NO_PAGES: readonly ChangelogPage[] = [];
/** B-976: away this long (PWA in the background, no reload) and coming back counts as a new visit. */
export const CHANGELOG_HINT_NEW_VISIT_MS = 30 * 60_000;
let hiddenSince: number | null = typeof document !== 'undefined' && document.hidden ? Date.now() : null;
const pageHidden = () => typeof document !== 'undefined' && document.hidden;
const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

/**
 * Release notes since the last visit (B-315 receipt, B-320 stacking), one page
 * at a time (B-715, specs/2026-10-whats-new.md §B-715): every major release
 * gets its own page, minor ones share a final page, oldest first. Until the
 * last page the dialog cannot be dismissed — no ✕, Esc and the backdrop do
 * nothing — and each finished page is recorded, so a reload resumes at the
 * first unread one. Deep-link loads never open it on their own (B-697); the
 * sidebar entry (MajorUpdateEntry) opens it on request. B-842: held back (deep
 * link, or the person already typing), it leaves a non-blocking toast
 * 「有 N 条更新说明 · 查看」 for this visit instead of nothing. B-976: that is now a
 * bar that stays until the notes are read (ChangelogHintBar) — the 10-second
 * toast ran out unseen on a page loaded in the background and left a phone's
 * session screen, which has no sidebar entry, with no sign of the notes. Nothing
 * is decided while the page is hidden; coming back to it decides again.
 */
export function ChangelogNotice({ preferHint = false }: { preferHint?: boolean }) {
  const { t, lang } = useTranslation();
  const toast = useToast();
  const machines = useAllMachines({ includeOffline: true });
  // Snapshot when opened: marking a page read must not reshuffle the pager under the reader.
  const [pages, setPages] = useState<readonly ChangelogPage[]>(NO_PAGES);
  const [pendingCliTarget, setPendingCliTarget] = useState<ChangelogRelease | null>(null);
  const [index, setIndex] = useState(0);
  const [open, setOpen] = useState(false);
  // B-697: a dialog the person opened (e.g. a `?task=` deep link) goes first;
  // the notes wait, unread, and show once it closes.
  const turn = useOverlayTurn(open, OVERLAY_PRIORITY.notice);

  const start = useCallback(() => {
    const next = changelogPages(currentPendingChangelog());
    if (next.length === 0) return;
    setPages(next);
    setPendingCliTarget(pendingChangelogCliTarget(changelogReadState()));
    setIndex(0);
    setOpen(true);
    noteChangelogSurfaced();
  }, []);
  // B-823: mounted after the first screen now — if the person is already
  // typing or tapping, the notes do not grab focus mid-sentence. B-842 / B-976:
  // they leave the 「有 N 条更新说明」 bar instead, which stays until they are read.
  const decideAuto = () => changelogAutoShownThisVisit() ? 'none' : changelogAutoAction({
    pending: currentPendingChangelog().length,
    // Keep setup accessible before the first connection. The update hint
    // remains available and the release is only marked read when opened.
    deepLink: enteredByDeepLink() || preferHint,
    interacted: userHasInteracted(),
  });
  // B-976: a page loaded in the background decides once someone looks at it.
  const [auto, setAuto] = useState(() => (pageHidden() ? 'none' : decideAuto()));
  const pending = usePendingChangelog();
  const pendingCount = pending.length;
  const featured = pending.find(release => release.featured && release.major);
  const latest = useRef({ auto, open });
  latest.current = { auto, open };
  const redecide = useCallback(() => {
    if (pageHidden() || latest.current.open) return;
    const next = latest.current.auto === 'none' ? decideAuto() : 'none';
    if (next !== 'none') { setAuto(next); return; }
    // Already surfaced once in this load: an entry that arrived since gets the bar, never a second pager.
    if (changelogAutoShownThisVisit() && hasUnsurfacedChangelog()) {
      noteChangelogSurfaced();
      reviveChangelogHint();
      showChangelogHint();
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // B-974g: `/v1/features` answers after mount; an entry it brings in surfaces like any other.
  useEffect(() => { if (pendingCount > 0) redecide(); }, [pendingCount, redecide]);
  // B-976: back in front (tab switch, PWA resume without a reload) — decide now; after a
  // long time away it is a new visit, so whatever is still unread shows the bar
  // again (closed with ✕, or the pager closed unread).
  useEffect(() => {
    const onVisibility = () => {
      if (pageHidden()) { hiddenSince ??= Date.now(); return; }
      if (hiddenSince !== null && Date.now() - hiddenSince >= CHANGELOG_HINT_NEW_VISIT_MS) {
        reviveChangelogHint();
        if (changelogAutoShownThisVisit() && !latest.current.open) showChangelogHint();
      }
      hiddenSince = null;
      redecide();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onVisibility);
    return () => { document.removeEventListener('visibilitychange', onVisibility); window.removeEventListener('pageshow', onVisibility); };
  }, [redecide]);
  const heldAbove = useOverlayHeldAbove(OVERLAY_PRIORITY.notice);
  useEffect(() => {
    if (auto === 'open') { noteChangelogAutoShown(); start(); }
    if (auto === 'hint') { noteChangelogAutoShown(); noteChangelogSurfaced(); showChangelogHint(); }
  }, [auto, start]);
  useEffect(() => onChangelogOpenRequest(start), [start]);
  // B-857: open → closed (by any way out) lets the feedback card queue after
  // the notes; B-857b: opened again (sidebar entry), it waits for that close too.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) { wasOpen.current = true; noteChangelogOpened(); }
    else if (wasOpen.current) { wasOpen.current = false; noteChangelogClosed(); }
  }, [open]);

  const releases = useMemo(() => pages.flatMap((page) => (page.kind === 'major' ? [page.release] : page.releases)), [pages]);
  const cliTarget = useMemo(() => changelogCliTarget(pendingCliTarget ? [...releases, pendingCliTarget] : releases), [releases, pendingCliTarget]);
  const cliNotices = useMemo(
    () => (cliTarget ? changelogCliNotices(machines, cliTarget) : []),
    [machines, cliTarget],
  );
  const cliCommand = cliTarget?.cliVersion ? cliUpdateInstallCommand(cliTarget.cliVersion) : null;
  const formatDate = (date: string) => new Intl.DateTimeFormat(lang, {
    month: 'short',
    day: 'numeric',
  }).format(new Date(`${date}T00:00:00`));

  const page = pages[Math.min(index, pages.length - 1)] as ChangelogPage | undefined;
  const total = pages.length;
  const last = index >= total - 1;
  const locked = !last;

  // B-315: only a deliberate acknowledgement marks releases read. On the last
  // page Esc and the backdrop still close without writing the receipt (earlier
  // pages are already recorded, so only that page comes back next time).
  const markAllRead = () => markChangelogReleasesRead(releases.map((release) => release.id));
  const acknowledge = () => {
    markAllRead();
    setOpen(false);
  };
  const next = () => {
    if (!page || last) return;
    markChangelogReleasesRead(pageReleaseIds(page));
    setIndex((i) => i + 1);
  };
  const previous = () => setIndex((i) => Math.max(0, i - 1));
  // "Try it" / docs on a page: that page counts as read; any later pages stay
  // unread (sidebar entry + next ordinary load) instead of being skipped.
  const leaveThroughLink = () => {
    if (last) { acknowledge(); return; }
    if (page) markChangelogReleasesRead(pageReleaseIds(page));
    setOpen(false);
  };
  const closeWithoutReading = () => { if (!locked) setOpen(false); };
  const keepOpenWhileLocked = (event: Event) => { if (locked) event.preventDefault(); };
  const copyCli = async () => {
    if (!cliCommand) return;
    try {
      await navigator.clipboard.writeText(cliCommand);
      toast.success(t('changelog.commandCopied'));
    } catch {
      toast.error(t('changelog.commandCopyFailed'));
    }
  };

  const major = page?.kind === 'major' ? page.release : null;
  const pageReleases = !page ? [] : page.kind === 'major' ? [page.release] : page.releases;
  const hasHighlights = pageReleases.some((release) => (release.highlights?.length ?? 0) > 0);
  const progress = total > 1 ? t('changelog.pageProgressLabel', { current: index + 1, total }) : null;

  return (
    <>
    <ChangelogHintBar count={pendingCount} headline={featured && t(featured.titleKey)} suppressed={open || heldAbove} onOpen={start} />
    <Dialog.Root open={open && turn} onOpenChange={(nextOpen) => nextOpen ? setOpen(true) : closeWithoutReading()}>
      <Dialog.Portal>
        <Dialog.Overlay className="wn-backdrop" />
        <Dialog.Content
          className="wn-card"
          // QA17 P2-3: a toast that would cover this card waits until it closes (Toast.tsx toastHeldByCard).
          data-toast-avoid
          aria-describedby="wn-description"
          data-multiple={(page?.kind === 'minor' && page.releases.length > 1) || undefined}
          data-featured={major?.featured || undefined}
          data-major={major ? true : undefined}
          data-highlights={hasHighlights || undefined}
          data-locked={locked || undefined}
          onEscapeKeyDown={keepOpenWhileLocked}
          onPointerDownOutside={keepOpenWhileLocked}
          onInteractOutside={keepOpenWhileLocked}
        >
          {!locked && (
            <button type="button" className="wn-close" aria-label={t('common.close')} title={lang.startsWith('zh') ? '稍后阅读' : 'Read later'} onClick={closeWithoutReading}>
              <X size={18} />
            </button>
          )}
          {major?.featured && <div className="wn-brand"><img src="/icon-192.png" width={44} height={44} alt=""/><span>{BRAND.name}<span>{major.featuredTaglineKey ? t(major.featuredTaglineKey) : lang.startsWith('zh') ? '全新工作台 · 重大界面更新' : 'A new workspace · Major UI update'}</span></span></div>}
          <div className="wn-top">
            <div className="wn-eyebrow"><Sparkles size={14} />{t('changelog.eyebrow')}{major && <MajorBadge />}</div>
            {total > 1 && (
              <div className="wn-progress" aria-hidden="true">
                <span className="mono">{t('changelog.pageProgress', { current: index + 1, total })}</span>
                <span className="wn-dots">{pages.map((p, i) => <span key={p.key} data-state={i < index ? 'done' : i === index ? 'current' : undefined} />)}</span>
              </div>
            )}
          </div>
          {/* Screen readers hear the position whenever the page changes. */}
          {progress && <p className="wn-sr" aria-live="polite">{progress}</p>}
          {page && (major ? (
            <MajorPage release={major} formatDate={formatDate} onNavigate={leaveThroughLink} />
          ) : page.kind === 'minor' && (
            <MinorPage releases={page.releases} paged={total > 1} formatDate={formatDate} onNavigate={leaveThroughLink} />
          ))}
          {last && cliNotices.length > 0 && cliCommand && cliTarget?.cliVersion && (
            <div className="wn-cli">
              <PackageOpen size={18} aria-hidden="true" />
              <div>
                <strong>{t('changelog.cliTitle')}</strong>
                <p>{t('changelog.cliBody', {
                  count: cliNotices.length,
                  version: cliTarget.cliVersion,
                  machines: cliNotices.map((notice) => notice.machineName).join(', '),
                })}</p>
                <button type="button" onClick={() => void copyCli()}>
                  <code>{cliCommand}</code>
                  <Clipboard size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {last && major?.featured && hasHighlights && <a className="wn-more is-full" href={`${BASE}/whats-new`} onClick={markAllRead}>{t('changelog.fullPage')}</a>}
          {last && <a className="wn-more" href={`${BASE}/changelog`} onClick={markAllRead}>{t('changelog.viewAll')}</a>}
          {locked && <p className="wn-locked-hint">{t('changelog.lockedHint', { total })}</p>}
          <div className="wn-nav" data-paged={total > 1 || undefined}>
            {total > 1 && index > 0 && (
              <button type="button" className="wn-prev" onClick={previous}>
                <ArrowLeft size={15} aria-hidden="true" />{t('changelog.previous')}
              </button>
            )}
            {locked ? (
              <button type="button" className="wn-done" onClick={next}>
                {t('changelog.next')}<ArrowRight size={15} aria-hidden="true" />
              </button>
            ) : (
              <button type="button" className="wn-done" onClick={acknowledge}>{total > 1 ? t('changelog.doneAll') : t('changelog.done')}</button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
    </>
  );
}

function MajorPage({ release, formatDate, onNavigate }: { release: ChangelogRelease; formatDate: (date: string) => string; onNavigate: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="wn-release-meta">
        <time dateTime={release.date}>{formatDate(release.date)}</time>
        {release.cliVersion && <span>CLI v{release.cliVersion}</span>}
      </div>
      <Dialog.Title>{t(release.titleKey)}</Dialog.Title>
      <Dialog.Description id="wn-description" className="wn-intro">{t(release.summaryKey)}</Dialog.Description>
      {release.hero && <div className="wn-hero"><ChangelogShotImage image={release.hero} motion={false} eager /></div>}
      {release.highlights?.length ? (
        <ChangelogHighlights release={release} onNavigate={onNavigate} />
      ) : (
        <ReleaseList release={release} />
      )}
    </>
  );
}

function MinorPage({ releases, paged, formatDate, onNavigate }: { releases: readonly ChangelogRelease[]; paged: boolean; formatDate: (date: string) => string; onNavigate: () => void }) {
  const { t } = useTranslation();
  const head = releases[0];
  if (releases.length === 1 && !paged) {
    return (
      <>
        <Dialog.Title>{t(head.titleKey)}</Dialog.Title>
        <Dialog.Description id="wn-description" className="wn-intro">{t(head.summaryKey)}</Dialog.Description>
        {head.highlights?.length ? <ChangelogHighlights release={head} onNavigate={onNavigate} /> : <ReleaseList release={head} />}
      </>
    );
  }
  const oldest = releases[releases.length - 1];
  return (
    <>
      <Dialog.Title>{paged ? t('changelog.minorPageTitle') : t('changelog.pendingTitle', { count: releases.length })}</Dialog.Title>
      <Dialog.Description id="wn-description" className="wn-intro">
        {paged ? t('changelog.minorPageSummary') : oldest.date === head.date
          ? t('changelog.pendingSummarySameDay', { date: formatDate(head.date) })
          : t('changelog.pendingSummary', { from: formatDate(oldest.date), to: formatDate(head.date) })}
      </Dialog.Description>
      <div className="wn-releases">
        {releases.map((release) => (
          <section className="wn-release" key={release.id} aria-labelledby={`wn-release-${release.id}`}>
            <div className="wn-release-meta">
              <time dateTime={release.date}>{formatDate(release.date)}</time>
              {release.cliVersion && <span>CLI v{release.cliVersion}</span>}
            </div>
            <h3 id={`wn-release-${release.id}`}>{t(release.titleKey)}</h3>
            <p>{t(release.summaryKey)}</p>
            {release.highlights?.length ? <ChangelogHighlights release={release} onNavigate={onNavigate} headingLevel={4} /> : <ReleaseList release={release} />}
          </section>
        ))}
      </div>
    </>
  );
}

function ReleaseList({ release }: { release: ChangelogRelease }) {
  const { t } = useTranslation();
  return (
    <ul className="wn-list">
      {release.itemKeys.map((key) => (
        <li key={key}><Check size={15} aria-hidden="true" />{t(key)}</li>
      ))}
    </ul>
  );
}
