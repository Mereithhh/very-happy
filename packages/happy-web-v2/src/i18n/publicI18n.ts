import { useSyncExternalStore } from 'react';
import { BRAND, brandCopy } from '@/app/brand';
import { SUPPORTED_LANGUAGE_CODES, type SupportedLanguage } from '@/text/_all';
import {
  LANGUAGE_CHANGE_EVENT,
  browserLanguageTags,
  readStoredPreferredLanguage,
  resolveLanguageFromTags,
  setDocumentLanguage,
} from './localeCore';

const en = {
  pwa: {
    eyebrow: 'WORK ANYWHERE // WEB APP', title: 'Install Very Happy',
    nativeBody: 'Launch the standalone workspace from your Home Screen—no browser-tab hunt required.',
    manualBody: 'Open the standalone workspace from your Home Screen. It uses the same account and relay.',
    install: 'Install web app', later: 'Not now', never: 'Never show again', done: 'Got it',
    iosSafariOne: 'Tap Share in the Safari toolbar',
    iosChromeOne: 'Tap Share beside the Chrome address bar',
    iosOtherOne: 'Open your browser Share menu',
    iosTwo: 'Choose Add to Home Screen, then confirm Add',
    manualOne: 'Open your browser menu', manualTwo: 'Choose Install app or Add to Home screen',
    close: 'Close install prompt', pending: 'Opening…',
  },
  shell: {
    skip: 'Skip to content', homeLabel: 'Very Happy home', navLabel: 'Primary navigation',
    docs: 'Docs', signIn: 'Sign in', getStarted: 'Get started', openApp: 'Open Very Happy', language: 'Language', automatic: 'Automatic',
    footerTagline: 'Very Happy · work anywhere, keep the thread', footerLabel: 'Footer navigation',
    switchToLight: 'Switch to light theme', switchToDark: 'Switch to dark theme',
    security: 'Security', privacy: 'Privacy', terms: 'Terms', source: 'Source',
    builtBy: 'Built by Mereithhh (JoJo)', sourceOnGitHub: 'Very Happy source code on GitHub',
  },
  landing: {
    pageTitle: 'Very Happy — One Web & PWA workspace for every machine and coding agent',
    heroEyebrow: 'OPEN-SOURCE CODING AGENT WORKSPACE',
    heroTitleA: 'Every machine.', heroTitleB: 'Every agent.', heroTitleC: 'Anywhere.',
    heroBody: 'Run Claude Code, Codex, Antigravity, Gemini CLI, pi, DeepSeek Harness, and real tmux terminals across all your computers in one Web/PWA console. Delegate parallel Teams, preview live Artifacts, and step in from your phone only when a decision needs you.',
    thesisA: 'ONE CONSOLE.', thesisB: 'SOLO SESSIONS · PARALLEL TEAMS · MAIN AGENT BRIEFING · CLOUD OR SELF-HOSTED.',
    primaryCta: 'Connect your first machine', secondaryCta: 'Try interactive workspace', tertiaryCta: 'Self-host with Docker',
    metaWeb: 'Web & mobile PWA', metaChoice: 'Claude Code · Codex · Antigravity · Gemini · pi · dsh', metaHost: 'MIT · Cloud or self-hosted',
    productEyebrow: 'REAL PRODUCT // SANITIZED DATA', productTitle: 'See the fleet. Open the work.',
    productBody: 'This is the interface you actually use: sessions from multiple machines in one project tree sidebar, with structured conversations, real tmux terminals, files, Artifacts, and the task board one click away.',
    webRecommended: 'WEB / PWA · RECOMMENDED', webRecommendedBody: 'The recommended daily command surface on desktop, tablet, and phone.',
    bridge: 'CLI + DAEMON + TMUX', bridgeBody: 'The machine-side bridge keeps ordinary xterm-256color text TUIs—not only coding agents—reachable.',
    agents: 'AGENT FABRIC · SHIPPED + BETA',
    agentsBody: 'First-class support for Claude Code, Codex, Antigravity (agy), and pi (pi is supported through its managed runner with Steer, question cards, sub-agent cards, and crash recovery) · DeepSeek Harness (dsh) · Gemini available from Web through a compatible ACP stdio endpoint (BETA · IMPLEMENTED) and upgraded Gemini ACP · OpenCode through the CLI ACP beta · any text TUI. Teams coordinates Claude Code, Codex, Antigravity, and pi in parallel on the machine you choose.',
    architecture: 'Architecture', matrix: 'Agent and MCP matrix',
    relayEyebrow: 'REGIONAL RELAY PLANE // LATENCY IS A ROUTING PROBLEM',
    relayTitleA: 'Keep the control plane central.', relayTitleB: 'Move the terminal path closer.',
    relayBody: 'The daemon probes every operator-configured relay and anchors to the lowest measured healthy RTT. The browser follows that machine assignment with a short-lived scoped token, so terminal bytes and machine RPC stop detouring through the data server.',
    relayFactRtt: 'REAL RTT · NOT GEOIP GUESSING', relayFactVisible: 'RELAY + LATENCY VISIBLE IN TERMINAL',
    relayFactFallback: 'LEGACY FALLBACK · WEBRTC NEXT', relayLink: 'Inspect the data flow',
    whatsNewEyebrow: 'WHAT’S NEW', whatsNewTitleA: 'Recently shipped.', whatsNewTitleB: 'Try it today.',
    whatsNewBody: 'The latest release, in the same format as the in-app notice: what each feature lets you do, and a screenshot of the real UI with example data.',
    whatsNewLink: 'All releases', whatsNewFull: 'See the full update',
    startEyebrow: 'FIRST CONNECTION // THREE MOVES', startTitle: 'From account to live work.',
    startBody: 'Verify your email once, connect a machine, then work from the Web or installed PWA.',
    stepOne: 'Verify your email', stepOneBody: 'Enter an email code to sign in. If the email is new and registration is open, the account is created automatically. Google and optional password login remain available when enabled by the relay.',
    stepTwo: 'Prepare the machine', stepTwoBody: 'Node 20.19+ within 20.x, 22.13+ within 22.x, or 24+ is required. Configure the local agent; tmux is recommended for durable terminals.',
    stepThree: 'Connect and keep it online', stepThreeBody: 'Open a conversation or terminal on the connected machine. When work calls for a team, choose Teams → New team.',
    quickStart: 'Complete quick start', deploymentEyebrow: 'DEPLOYMENT CHOICE',
    deploymentTitle: 'Cloud convenience or your own infrastructure.',
    deploymentBody: 'Start immediately with Very Happy Cloud, or run the same open-source stack yourself when you need your own access policy, storage, backups, and operational controls.',
    cloud: 'Very Happy Cloud', cloudBody: 'Fastest start · capacity-limited · no uptime SLA', cloudLabel: 'Read the Very Happy Cloud guide',
    selfHosted: 'Self-hosted', selfHostedBody: 'Your operator, access policy, storage, and backups', selfHostedLabel: 'Read the self-hosting guide',
    teamsAndLabs: 'Teams & AI labs', teamsAndLabsBody: 'OIDC SSO · global model channels · request-tagged feedback export · audit sink', teamsAndLabsLabel: 'Read the teams and AI labs self-hosting section',
    securityDetails: 'Privacy and security details',
    finalEyebrow: 'WHY VERY HAPPY // WORK ANYWHERE', finalTitleA: 'The interface carries the overhead.', finalTitleB: 'You get to be Very Happy.',
    finalBody: 'One agent or a whole team: keep the work in view, from the first idea to the reviewed result.', viewSource: 'View source',
  },
  docs: {
    chaptersLabel: 'Documentation chapters', pageTitle: 'Documentation — Very Happy', notFoundTitle: 'Not found — Very Happy Docs',
    missingEyebrow: '404 // DOC NOT FOUND', missingTitle: 'That chapter is not here.', missingBody: 'The documentation may have moved.', home: 'Documentation home',
    mobileTitle: 'Documentation', toggle: 'Toggle chapters', eyebrow: 'DOCUMENTATION',
    aside: 'Choose Cloud or self-hosting for your environment.', asideLink: 'Privacy and security.',
    onThisPage: 'ON THIS PAGE', fieldManual: 'THE FIELD MANUAL', indexTitleA: 'Build from anywhere.', indexTitleB: 'Operate with clarity.',
    indexLead: 'Connect a machine, choose an agent, and keep the system healthy from Web or an installed PWA.',
    guides: 'FOCUSED GUIDES · ONE WORKSPACE', interfaceEyebrow: 'THE INTERFACE IN THIS GUIDE', interfaceTitle: 'Learn the product you will actually use.',
    interfaceBody: "The interface below uses the authenticated app's production component styles and Console tokens with sanitized fixture data.",
    openGuide: 'Open guide', fieldGuide: 'FIELD GUIDE', adjacent: 'Adjacent chapters', end: 'Keep the thread.', copyCode: 'Copy', copied: 'Copied',
    filterPlaceholder: 'Filter guides…', filterLabel: 'Filter documentation chapters', filterEmpty: 'No matching guides.',
    groups: { start: 'Start', work: 'Core workspace', extend: 'Automate & extend', operate: 'Deploy & operate', understand: 'Architecture & trust' },
  },
  whatsNew: {
    pageTitle: 'What’s new — Very Happy', eyebrow: 'WHAT’S NEW', openApp: 'Open Very Happy', updateCli: 'Update your machines',
    heroMeta: 'WEB + CLI', highlightsEyebrow: 'HIGHLIGHTS', highlightsTitle: 'Four things to try today.',
    topicsEyebrow: 'AND ACROSS THE APP', topicsTitle: 'Smaller changes you will notice.',
    restEyebrow: 'EVERYTHING ELSE', webList: 'Web', cliList: 'CLI',
    upgradeEyebrow: 'UPGRADE', upgradeTitle: 'Update the CLI on each machine.',
    upgradeBody: 'The web app updates by itself. Run this once on every machine that runs the daemon; it installs the exact release and hands running sessions over safely.',
    copy: 'Copy', copied: 'Copied', allReleases: 'All releases', docs: 'Read the docs', example: 'Screens show the real app with example data.',
  },
} as const;

type Widen<T> = T extends string ? string : { [K in keyof T]: Widen<T[K]> };
type PublicCopy = Widen<typeof en>;

const zhHans: PublicCopy = {
  pwa: {
    eyebrow: '随时工作 // WEB APP', title: '安装 Very Happy',
    nativeBody: '从桌面或主屏幕一键进入独立工作区，不需要先找到浏览器标签页。',
    manualBody: '从桌面或主屏幕直接进入独立工作区；安装后仍使用同一个账号和中继。',
    install: '安装 Web App', later: '暂不', never: '不再提示', done: '知道了',
    iosSafariOne: '点 Safari 工具栏里的“分享”',
    iosChromeOne: '点 Chrome 地址栏旁的“分享”',
    iosOtherOne: '打开浏览器的“分享”菜单',
    iosTwo: '选择“添加到主屏幕”，再确认“添加”',
    manualOne: '打开浏览器菜单', manualTwo: '选择“安装应用”或“添加到主屏幕”',
    close: '关闭安装提示', pending: '正在打开…',
  },
  shell: {
    skip: '跳到正文', homeLabel: 'Very Happy 首页', navLabel: '主导航',
    docs: '文档', signIn: '登录', getStarted: '开始使用', openApp: '打开 Very Happy', language: '语言', automatic: '自动',
    footerTagline: 'Very Happy · 随处工作，保持上下文', footerLabel: '页脚导航',
    switchToLight: '切换到浅色主题', switchToDark: '切换到深色主题',
    security: '安全', privacy: '隐私', terms: '条款', source: '源码',
    builtBy: '由 Mereithhh（JoJo）开发', sourceOnGitHub: 'GitHub 上的 Very Happy 源码',
  },
  landing: {
    pageTitle: 'Very Happy — 跨机器、跨 Agent 的开源 Web 与 PWA 统一工作台',
    heroEyebrow: '开源 CODING AGENT 统一工作台',
    heroTitleA: '每台机器', heroTitleB: '每个 Agent', heroTitleC: '随时随地',
    heroBody: '把所有电脑上的 Claude Code、Codex、Antigravity、Gemini CLI、pi、DeepSeek Harness 与持久 tmux 终端接入同一个 Web/PWA 控制台。并行调度 Agent Teams、实时预览沙箱 Artifacts，离开工位也能用手机只处理需要你拍板的决策。',
    thesisA: '一套控制台', thesisB: '单兵深聊 · 多 AGENT 团队 · 主 AGENT 汇报板 · 云端或自托管同源',
    primaryCta: '连接第一台机器', secondaryCta: '免登录体验工作台', tertiaryCta: 'Docker 一键自托管',
    metaWeb: 'Web 与手机 PWA', metaChoice: 'Claude Code · Codex · Antigravity · Gemini · pi · dsh', metaHost: 'MIT 开源 · 云端或自托管',
    productEyebrow: '真实产品 // 脱敏数据', productTitle: '看清全局，打开工作',
    productBody: '这就是你每天真正使用的工作台：侧栏按项目树汇总多台机器的会话，结构化对话、持久 tmux 终端、文件、Artifacts 沙箱与任务看板一键直达。',
    webRecommended: 'WEB / PWA · 推荐', webRecommendedBody: '桌面、平板与手机上的日常指挥界面。',
    bridge: 'CLI + DAEMON + TMUX', bridgeBody: '机器侧桥接让普通 xterm-256color 文本 TUI 也能远程访问，而不只支持编程 Agent。',
    agents: 'AGENT 网络 · 已发布 + BETA',
    agentsBody: '一等公民支持 Claude Code、Codex、Antigravity（agy）与 pi（pi 支持运行中 Steer、问题卡、子代理卡片与崩溃恢复）· DeepSeek Harness（dsh）· Gemini 通过兼容的 ACP stdio 端点（BETA · 已实现）与升级版 Gemini ACP 接入 · OpenCode 通过 CLI ACP beta 接入 · 支持任意文本 TUI。Teams 支持 Claude Code、Codex、Antigravity 与 pi 在选定电脑上并行协作。',
    architecture: '架构', matrix: 'Agent 与 MCP 支持矩阵',
    relayEyebrow: '区域 RELAY 平面 // 延迟是路由问题',
    relayTitleA: '控制面保持集中', relayTitleB: '让终端链路离机器更近',
    relayBody: 'Daemon 并行探测运营方配置的 Relay，并锚定实测 RTT 最低的健康节点。浏览器使用短期、机器级 token 跟随同一分配，让终端字节和机器 RPC 不再绕行中央数据服务器。',
    relayFactRtt: '实测 RTT · 不靠 GEOIP 猜测', relayFactVisible: '终端显示 RELAY 与延迟',
    relayFactFallback: '旧链路回退 · WEBRTC 下一步', relayLink: '查看数据流',
    whatsNewEyebrow: '最新更新', whatsNewTitleA: '刚刚上线。', whatsNewTitleB: '今天就能用。',
    whatsNewBody: '最近一个版本的亮点，和应用内更新通知同一个格式：每个功能能帮你做什么，配一张真实界面的截图（示例数据）。',
    whatsNewLink: '全部更新记录', whatsNewFull: '查看完整更新页',
    startEyebrow: '首次连接 // 三步完成', startTitle: '从身份验证到开始工作',
    startBody: '验证一次邮箱，连接一台机器，然后从 Web 或已安装的 PWA 开始工作。',
    stepOne: '验证邮箱', stepOneBody: '输入邮箱验证码即可登录；如果是新邮箱且允许注册，系统会自动创建账户。中继启用时，也可使用 Google 或密码登录。',
    stepTwo: '准备机器', stepTwoBody: '需要 Node 20.19+（20.x）、22.13+（22.x）或 24+。配置本地 Agent；推荐使用 tmux 保持终端持久运行。',
    stepThree: '连接并保持在线', stepThreeBody: '在已连接的机器上打开对话或终端；需要协作时，再选择“团队 → 新建团队”。',
    quickStart: '查看完整快速开始', deploymentEyebrow: '部署选择',
    deploymentTitle: '使用云端，或掌控自己的基础设施',
    deploymentBody: '使用 Very Happy Cloud 可以立即开始；如果需要自己的访问策略、存储、备份与运维控制，也可以运行同一套开源服务。',
    cloud: 'Very Happy Cloud', cloudBody: '最快开始 · 容量有限 · 不提供在线率 SLA', cloudLabel: '阅读 Very Happy Cloud 指南',
    selfHosted: '自托管', selfHostedBody: '由你掌控运营方、访问策略、存储与备份', selfHostedLabel: '阅读自托管指南',
    teamsAndLabs: '研发团队与模型实验室', teamsAndLabsBody: 'OIDC 单点登录 · 全局模型渠道 · 请求打标与反馈导出 · 审计旁路', teamsAndLabsLabel: '阅读团队与模型实验室自托管说明',
    securityDetails: '隐私与安全详情',
    finalEyebrow: '为什么选择 VERY HAPPY // 随处工作', finalTitleA: '界面替你承担繁琐', finalTitleB: '你只管保持 Very Happy',
    finalBody: '一个 agent，或一支团队。从最初的想法，到验收后的结果，都在同一个工作区。', viewSource: '查看源码',
  },
  docs: {
    chaptersLabel: '文档章节', pageTitle: '文档 — Very Happy', notFoundTitle: '未找到 — Very Happy 文档',
    missingEyebrow: '404 // 未找到文档', missingTitle: '这个章节不存在。', missingBody: '文档可能已经移动。', home: '返回文档首页',
    mobileTitle: '文档', toggle: '切换章节', eyebrow: '文档',
    aside: '请根据你的环境选择云端或自托管。', asideLink: '隐私与安全。',
    onThisPage: '本页内容', fieldManual: '现场手册', indexTitleA: '随处开始构建。', indexTitleB: '清晰掌控运行。',
    indexLead: '连接机器、选择 Agent，并通过 Web 或已安装的 PWA 保持系统健康。',
    guides: '篇聚焦指南 · 一个工作区', interfaceEyebrow: '指南中的真实界面', interfaceTitle: '学习你真正会使用的产品。',
    interfaceBody: '下方界面使用已认证 App 的生产组件样式与 Console token，并配合脱敏示例数据。',
    openGuide: '打开指南', fieldGuide: '操作指南', adjacent: '相邻章节', end: '保持上下文。', copyCode: '复制', copied: '已复制',
    filterPlaceholder: '筛选章节…', filterLabel: '筛选文档章节', filterEmpty: '没有匹配的章节。',
    groups: { start: '快速上手', work: '核心工作台', extend: '自动化与扩展', operate: '部署与运维', understand: '架构与安全' },
  },
  whatsNew: {
    pageTitle: '更新了什么 — Very Happy', eyebrow: '最新更新', openApp: '打开 Very Happy', updateCli: '升级机器上的 CLI',
    heroMeta: '网页 + CLI', highlightsEyebrow: '亮点', highlightsTitle: '今天就能试的四件事。',
    topicsEyebrow: '还有这些', topicsTitle: '用起来就能感觉到的改进。',
    restEyebrow: '其他改进', webList: '网页', cliList: 'CLI',
    upgradeEyebrow: '升级', upgradeTitle: '在每台机器上升级 CLI。',
    upgradeBody: '网页会自动更新。在每台运行 daemon 的机器上执行一次下面的命令：安装确切版本，并安全接管正在运行的会话。',
    copy: '复制', copied: '已复制', allReleases: '全部更新记录', docs: '看文档', example: '截图来自真实界面，数据为示例。',
  },
};

// B-637: the public/PWA copy names the product too; swap it once per language
// for a white-labelled relay (B-624) and keep the default build's objects as-is.
const dictionaries: Partial<Record<SupportedLanguage, PublicCopy>> = { en: brandCopy(en, BRAND), 'zh-Hans': brandCopy(zhHans, BRAND) };
let liveLanguage: SupportedLanguage | null = null;
const listeners = new Set<() => void>();

function resolveLanguage(): SupportedLanguage {
  return liveLanguage
    ?? readStoredPreferredLanguage(SUPPORTED_LANGUAGE_CODES)
    ?? resolveLanguageFromTags(browserLanguageTags(), SUPPORTED_LANGUAGE_CODES, 'en');
}

function notify() {
  setDocumentLanguage(resolveLanguage());
  listeners.forEach((listener) => listener());
}

if (typeof window !== 'undefined') {
  window.addEventListener(LANGUAGE_CHANGE_EVENT, (event) => {
    const language = (event as CustomEvent<string>).detail;
    if (!SUPPORTED_LANGUAGE_CODES.includes(language as SupportedLanguage)) return;
    liveLanguage = language as SupportedLanguage;
    notify();
  });
  window.addEventListener('storage', (event) => {
    if (event.key !== 'mmkv:default:settings') return;
    liveLanguage = null;
    notify();
  });
}

export function getPublicLanguage(): SupportedLanguage { return resolveLanguage(); }
export function getPublicCopy(language = resolveLanguage()): PublicCopy { return dictionaries[language] ?? dictionaries.en ?? en; }

export function usePublicI18n() {
  const language = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    getPublicLanguage,
    getPublicLanguage,
  );
  setDocumentLanguage(language);
  return { language, copy: getPublicCopy(language) };
}
