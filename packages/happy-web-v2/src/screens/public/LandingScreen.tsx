import { BROWSER_STORE_URL } from '@slopus/happy-wire';
import { ArrowRight, Cable, Check, Copy, Github, Globe2, MonitorSmartphone, Server, ShieldCheck, TerminalSquare } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { hasStoredAccount, PublicFooter, PublicHeader } from './PublicShell';
import { CapabilityAtlas } from './CapabilityAtlas';
import { CoreFeatureProofs } from './CoreFeatureProofs';
import { KeyboardWorkflowProof } from './KeyboardWorkflowProof';
import { MobileContinuityProof } from './MobileContinuityProof';
import { ProductWorkspacePreview } from './ProductWorkspacePreview';
import { GlobalRelayMap } from './GlobalRelayMap';
import { RuntimeArchitectureProof } from './RuntimeArchitectureProof';
import { TeamsStory } from './TeamsStory';
import { SchedulerTopologyProof } from './SchedulerTopologyProof';
import { WhyVeryHappy } from './WhyVeryHappy';
import { BOOTSTRAP_COMMAND, DAEMON_START_COMMAND, GITHUB_URL, INSTALL_COMMAND, LOGIN_COMMAND } from './publicContent';
import { EXTERNAL_LINK } from '@/app/attribution';
import { usePublicI18n } from '@/i18n/publicI18n';
import { visibleChangelogReleases } from '@/app/changelogRelease';
import { useServerFeatures } from '@/sync/serverFeatures';
import { ChangelogHighlights } from '@/app/ChangelogHighlights';
import { useTranslation } from '@/i18n/useTranslation';
import { AsciiField } from '@/ui/asciiField/AsciiField';
import { HeroMark } from './HeroMark';
import { BRAND } from '@/app/brand';
import './public.css';

function ProductShowcase() {
  const { language, copy } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const c = copy.landing;
  return <section className="pub-product" id="workspace" aria-labelledby="product-title">
    <div className="pub-product-intro"><div><div className="eyebrow">{c.productEyebrow}</div><h2 id="product-title">{c.productTitle}</h2></div><p>{c.productBody}</p></div>
    <div className="pub-product-frame"><div className="pub-product-frame-head mono"><span><i /> {zh ? '工作台示例 · 演示数据' : 'EXAMPLE WORKSPACE · DEMO DATA'}</span><span>3 {zh ? '台机器' : 'MACHINES'} · CLAUDE + CODEX + AGY + PI + TTY</span></div><ProductWorkspacePreview fileTransferDemo /></div>
    <div className="pub-product-caption mono"><span>{zh ? '一个侧栏 · 多机器项目树' : 'ONE SIDEBAR · MULTI-MACHINE PROJECT TREE'}</span><span>{zh ? '粘贴文件 → 选定机器 · 8 MB · 不自动执行' : 'PASTE FILE → SELECTED MACHINE · 8 MB · NO AUTO-RUN'}</span><span>{zh ? '派发 · 观察 · 接管' : 'DISPATCH · WATCH · STEP IN'}</span></div>
    <div className="pub-product-facts">
      <article><MonitorSmartphone size={18} /><div><span className="mono">{c.webRecommended}</span><strong>{c.webRecommendedBody}</strong></div></article>
      <article><Cable size={18} /><div><span className="mono">{c.bridge}</span><strong>{c.bridgeBody}</strong></div></article>
      <article><TerminalSquare size={18} /><div><span className="mono">{c.agents}</span><strong>{c.agentsBody}</strong></div></article>
    </div>
    <div className="pub-product-links"><Link to="/docs/quickstart">{c.quickStart} <ArrowRight size={14} /></Link><Link to="/docs/architecture">{c.architecture} <ArrowRight size={14} /></Link><Link to="/docs/integrations">{c.matrix} <ArrowRight size={14} /></Link></div>
  </section>;
}

/**
 * B-677: the newest release that has highlight cards, rendered with the same
 * component as the in-app notice and /changelog so the site never drifts from
 * what shipped. "Try it" actions that need the workspace are hidden (inApp=false).
 * Uses normal navigation (`<a href>`) so anonymous visitors in PublicRoot hand
 * off cleanly to AppRoot's unauthenticated `/whats-new` and `/changelog` routes.
 */
function WhatsNewShowcase() {
  const { copy } = usePublicI18n();
  const { t } = useTranslation();
  const c = copy.landing;
  const release = visibleChangelogReleases(useServerFeatures()).find((r) => (r.highlights?.length ?? 0) > 0);
  if (!release) return null;
  const base = import.meta.env.BASE_URL;
  return <section className="pub-whatsnew" aria-labelledby="whatsnew-title">
    <div className="pub-whatsnew-copy">
      <div className="eyebrow">{c.whatsNewEyebrow}</div>
      <h2 id="whatsnew-title">{c.whatsNewTitleA}<br /><span>{c.whatsNewTitleB}</span></h2>
      <p>{c.whatsNewBody}</p>
      <div className="pub-whatsnew-release mono"><time dateTime={release.date}>{release.date}</time><span>{t(release.titleKey)}</span></div>
      <a href={`${base}whats-new`}>{c.whatsNewFull} <ArrowRight size={14} /></a>
      <a href={`${base}changelog`}>{c.whatsNewLink} <ArrowRight size={14} /></a>
    </div>
    <div className="pub-whatsnew-cards"><ChangelogHighlights release={{ ...release, itemKeys: [], topics: [] }} inApp={false} /></div>
  </section>;
}

function RegionalRelayProof() {
  const { copy } = usePublicI18n();
  const c = copy.landing;
  return <section className="pub-relay" aria-labelledby="relay-title">
    <div className="pub-relay-copy">
      <div className="eyebrow">{c.relayEyebrow}</div>
      <h2 id="relay-title">{c.relayTitleA}<br /><span>{c.relayTitleB}</span></h2>
      <p>{c.relayBody}</p>
      <div className="pub-relay-facts mono">
        <span>{c.relayFactRtt}</span>
        <span>{c.relayFactVisible}</span>
        <span>{c.relayFactFallback}</span>
      </div>
      <Link to="/docs/architecture">{c.relayLink} <ArrowRight size={14} /></Link>
    </div>
    <GlobalRelayMap />
  </section>;
}

function StartAndTrust() {
  const { language, copy } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const c = copy.landing;
  const [copiedBootstrap, setCopiedBootstrap] = useState(false);
  const copyBootstrap = async () => {
    try {
      await navigator.clipboard.writeText(BOOTSTRAP_COMMAND);
      setCopiedBootstrap(true);
      window.setTimeout(() => setCopiedBootstrap(false), 1800);
    } catch { /* clipboard unavailable */ }
  };
  return <section className="pub-start" aria-labelledby="start-title">
    <header className="pub-start-head">
      <div className="eyebrow">{c.startEyebrow}</div>
      <h2 id="start-title">{c.startTitle}</h2>
      <p>{c.startBody}</p>
    </header>
    <div className="pub-start-main">
      <div className="pub-bootstrap-box">
        <div className="pub-bootstrap-head mono">
          <span>{zh ? 'macOS / Linux 一条命令配对引导（无 sudo）' : 'ONE-COMMAND MACOS / LINUX BOOTSTRAP (NO SUDO)'}</span>
          <button type="button" className="pub-bootstrap-copy mono" onClick={() => void copyBootstrap()} aria-label={zh ? '复制安装引导命令' : 'Copy bootstrap command'}>
            {copiedBootstrap ? <Check size={13} /> : <Copy size={13} />}
            <span>{copiedBootstrap ? copy.docs.copied : copy.docs.copyCode}</span>
          </button>
        </div>
        <pre className="mono"><code>{BOOTSTRAP_COMMAND}</code></pre>
      </div>
      <ol>
        <li><span className="mono">01</span><div><h3>{c.stepOne}</h3><p>{c.stepOneBody}</p></div></li>
        <li><span className="mono">02</span><div><h3>{c.stepTwo}</h3><code>{`${INSTALL_COMMAND}\nvery-happy doctor`}</code><p>{c.stepTwoBody}</p></div></li>
        <li><span className="mono">03</span><div><h3>{c.stepThree}</h3><code>{`${LOGIN_COMMAND}\n${DAEMON_START_COMMAND}`}</code><p>{c.stepThreeBody}</p></div></li>
      </ol>
      <div className="pub-browser-links">
        <a href={BROWSER_STORE_URL} {...EXTERNAL_LINK}><Globe2 size={16} />{zh ? '安装 Chrome 扩展' : 'Install Chrome extension'} <ArrowRight size={15} /></a>
        <Link to="/docs/browser">{zh ? '预览网页与连接标签页' : 'Preview pages and connect tabs'}</Link>
      </div>
      <Link className="pub-start-guide" to="/docs/quickstart">{c.quickStart} <ArrowRight size={15} /></Link>
    </div>
    <aside className="pub-start-trust" aria-labelledby="trust-title">
      <div className="eyebrow">{c.deploymentEyebrow}</div>
      <h2 id="trust-title">{c.deploymentTitle}</h2>
      <p>{c.deploymentBody}</p>
      <div className="pub-start-choice"><Globe2 size={18} /><div><strong>{c.cloud}</strong><span>{c.cloudBody}</span></div><Link to="/docs/cloud" aria-label={c.cloudLabel}><ArrowRight size={15} /></Link></div>
      <div className="pub-start-choice"><Server size={18} /><div><strong>{c.selfHosted}</strong><span>{c.selfHostedBody}</span></div><Link to="/docs/self-hosting" aria-label={c.selfHostedLabel}><ArrowRight size={15} /></Link></div>
      <div className="pub-start-choice"><ShieldCheck size={18} /><div><strong>{c.teamsAndLabs}</strong><span>{c.teamsAndLabsBody}</span></div><Link to={`/docs/self-hosting#${zh ? 'section-研发团队与模型实验室' : 'section-teams-ai-labs'}`} aria-label={c.teamsAndLabsLabel}><ArrowRight size={15} /></Link></div>
      <Link className="pub-start-security" to="/docs/security">{c.securityDetails} <ArrowRight size={15} /></Link>
    </aside>
  </section>;
}

function HeroProductStage() {
  const { language } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const tiltStage = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    event.currentTarget.style.setProperty('--stage-ry', `${x * 9}deg`);
    event.currentTarget.style.setProperty('--stage-rx', `${y * -7}deg`);
  };
  const resetStage = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.style.setProperty('--stage-ry', '0deg');
    event.currentTarget.style.setProperty('--stage-rx', '0deg');
  };

  return <div className="pub-hero-stage" onPointerMove={tiltStage} onPointerLeave={resetStage}>
    <div className="pub-stage-fabric mono" aria-hidden="true">
      <span className="pub-stage-orbit pub-stage-orbit--outer" />
      <span className="pub-stage-orbit pub-stage-orbit--inner" />
      <span className="pub-stage-scan" />
      <span className="pub-stage-link pub-stage-link--one" />
      <span className="pub-stage-link pub-stage-link--two" />
      <span className="pub-stage-link pub-stage-link--three" />
      <span className="pub-stage-packet pub-stage-packet--one" />
      <span className="pub-stage-packet pub-stage-packet--two" />
      <span className="pub-stage-packet pub-stage-packet--three" />
    </div>
    <div className="pub-stage-float"><aside className="pub-hero-product" aria-label={zh ? '可交互的脱敏 Very Happy 调度系统图' : 'Interactive sanitized Very Happy scheduler system map'}>
      <div className="pub-hero-product-head mono"><span><i /> {zh ? '交互式系统图 · 当前路径' : 'INTERACTIVE SYSTEM MAP · CURRENT PATHS'}</span><span>{zh ? '机器' : 'MACHINES'} × AGENTS</span></div>
      <SchedulerTopologyProof />
      <div className="pub-hero-product-foot mono"><span>{zh ? '手机 / WEB 控制面' : 'PHONE / WEB CONTROL PLANE'}</span><span>{zh ? '选择 · 派发 · 接管' : 'SELECT · DISPATCH · STEP IN'}</span></div>
    </aside></div>
    <div className="pub-stage-telemetry mono" aria-hidden="true"><span>{zh ? '一个账户' : 'ONE ACCOUNT'}</span><span>{zh ? '多个运行环境' : 'MANY RUNTIMES'}</span><span>{zh ? '人始终掌控' : 'HUMAN IN CONTROL'}</span></div>
  </div>;
}

export function LandingScreen() {
  const { language, copy } = usePublicI18n();
  const c = copy.landing;
  const signedIn = hasStoredAccount();
  const start = (
    <a className="pub-button is-primary" href={signedIn ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}login`}>
      {signedIn ? copy.shell.openApp : c.primaryCta} <ArrowRight size={16} />
    </a>
  );
  useEffect(() => { document.title = c.pageTitle; }, [c.pageTitle, language]);
  return <div className="pub-page pub-landing"><PublicHeader /><main id="main-content">
    <section className="pub-hero hub-hero" aria-labelledby="hero-title">
      <AsciiField preset="hero" mark className="pub-hero-ascii" />
      <div className="pub-hero-copy">
        <HeroMark label={BRAND.name} />
        <div className="eyebrow">{c.heroEyebrow}</div>
        <h1 id="hero-title" className={`pub-fleet-title${language === 'zh-Hans' ? ' is-zh' : ''}`}>
          {c.heroTitleA}<br />{c.heroTitleB}<br /><span>{c.heroTitleC}<br />{c.heroTitleD}</span>
        </h1>
        <p>{c.heroBody}</p>
        <div className="pub-actions">
          {start}
          <a className="pub-button" href="#how-it-works">{c.secondaryCta}</a>
          <Link className="pub-button" to="/docs/self-hosting"><Server size={15} /> {c.tertiaryCta}</Link>
        </div>
        <div className="pub-meta mono"><span>{c.metaWeb}</span><span>{c.metaChoice}</span><span>{c.metaHost}</span></div>
      </div>
      <HeroProductStage />
    </section>
    <WhyVeryHappy />
    <ProductShowcase />
    <div className="pub-ascii-divider"><AsciiField preset="divider" /></div>
    <TeamsStory />
    <CapabilityAtlas />
    <WhatsNewShowcase />
    <RuntimeArchitectureProof />
    <RegionalRelayProof />
    <StartAndTrust />
    <MobileContinuityProof />
    <CoreFeatureProofs />
    <KeyboardWorkflowProof compact />
    <section className="pub-final"><AsciiField preset="band" className="pub-final-ascii" /><div><div className="eyebrow">{c.finalEyebrow}</div><h2>{c.finalTitleA}<br /><span>{c.finalTitleB}</span></h2><p>{c.finalBody}</p></div><div className="pub-actions">{start}<a className="pub-button" href={GITHUB_URL} {...EXTERNAL_LINK}><Github size={16} /> {c.viewSource}</a></div></section>
  </main><PublicFooter /></div>;
}
