import { useState } from 'react';
import {
  ArrowRight,
  Bot,
  Clock,
  FolderKanban,
  MonitorSmartphone,
  Puzzle,
  Users,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { BRAND, brandText } from '@/app/brand';
import { usePublicI18n } from '@/i18n/publicI18n';
import './capabilityAtlas.css';

interface CapabilityEntry {
  id: string;
  code: string;
  Icon: typeof Bot;
  tag: string;
  title: string;
  summary: string;
  surface: string;
  highlights: readonly string[];
  command: string;
  docHref: string;
  docLabel: string;
  subHref?: string;
  subLabel?: string;
}

const CAPABILITIES_EN: readonly CapabilityEntry[] = [
  {
    id: 'work-anywhere',
    code: '01',
    Icon: MonitorSmartphone,
    tag: 'WORK ANYWHERE · ZERO CLIENT',
    title: 'Browser & PWA workbench plus cross-machine CLI attach',
    summary: 'Skip heavy desktop installs. Live in space-scoped Desktop Workbench Tabs on any browser or mobile PWA, drop into durable tmux TTYs, or attach straight from another computer’s local terminal.',
    surface: 'Web / PWA Workbench Tabs · durable tmux TTY · 8 MB file handoff · CLI terminal attach',
    highlights: [
      'Desktop-grade multi-tab browser workbench with independent drafts and instant Service Worker updates—no Electron bloat or App Store delay',
      'Immersive browser terminals plus same-account cross-machine CLI attach (CLI 0.2.273+) with ephemeral per-attach keys and Ctrl+] detach',
      'Full mobile PWA ergonomics: push notifications, 44px touch targets, hold-to-talk voice composer, and pull-to-reconnect',
    ],
    command: 'very-happy terminal list && very-happy terminal attach MACHINE/TERMINAL',
    docHref: '/docs/terminals',
    docLabel: 'Explore Web terminals & CLI attach',
    subHref: '/docs/keyboard',
    subLabel: 'Keyboard & PWA guide',
  },
  {
    id: 'agents',
    code: '02',
    Icon: Bot,
    tag: '6+ AGENTS · STRUCTURED WORKBENCH',
    title: 'Every major coding agent in one structured surface',
    summary: 'Run Claude Code, Codex, Antigravity (agy), and native pi RPC alongside Gemini CLI, DeepSeek Harness (dsh), and OpenClaw—with structured tool diffs, live Steer, point-in-time forking, and crash recovery on supported harnesses.',
    surface: 'Claude SDK · Codex app-server · Antigravity & Gemini ACP · native pi RPC · tmux TTY',
    highlights: [
      'One-click user-level npm install or upgrade for Claude Code, Codex, Gemini CLI, and pi from the Web machine screen—never sudo',
      'Fork conversations mid-turn or before a selected message (Claude, Codex, agy), edit/retry prompts with attachments, and switch credentials in place',
      'Isolated Git worktree sessions, /btw side chat, editable drafts, and answerable question cards across supported harnesses',
    ],
    command: 'very-happy spawn --agent agy --dir ~/code/app --prompt "Audit auth flow"',
    docHref: '/docs/sessions',
    docLabel: 'Explore agent conversations',
  },
  {
    id: 'plugins',
    code: '03',
    Icon: Puzzle,
    tag: 'THE PLUGIN MOAT · SMALL CORE',
    title: 'Local-to-anywhere Web Plugins keep the core lean',
    summary: 'Instead of bloating the core with rigid vertical tools, ship useful workflows as permission-gated local plugins—proxied straight from your machine to desktop and mobile PWA with zero VPN or HTTPS setup.',
    surface: '1-click Official Plugins · sidebar badges · isolated *.p.<host> panels · Needs my decision cards · session widgets',
    highlights: [
      'Install 4 SHA-256-verified official plugins in one click from Settings → Plugins (GitHub PR Watch, GPU & Job Monitor, Deploy Approval Gate, Hello Board)—lifecycle supervised by your daemon',
      'Full-page panels reverse-proxy server → daemon → 127.0.0.1 in an isolated origin, so local scripts and hardware monitors work on your phone outside your network',
      'Every permission requires explicit human approval; point your coding agent at skills/very-happy-plugins/SKILL.md and docs/plugin-ui.md to build bespoke personal tools in minutes',
    ],
    command: '# Settings → Plugins → Official plugins (1-click)  OR:\nvery-happy plugin add ./vh-plugin.json && very-happy plugin doctor <id>',
    docHref: '/docs/plugins',
    docLabel: 'Explore the Plugin platform',
  },
  {
    id: 'main-agent',
    code: '04',
    Icon: Clock,
    tag: 'ONE PERSON · FULL FLEET',
    title: 'Parallel Agent Teams, Main agent & Waiting on you inbox',
    summary: 'Multiply one engineer’s output without patrolling 20 open tabs: delegate up to 32 parallel worktree tasks to Agent Teams, hand work to your Main agent, and decide only on items waiting in Briefing.',
    surface: 'Agent Teams (32 worktrees) · /main-agent · Briefing inbox · zero-LLM Precheck Automations',
    highlights: [
      'Teams splits one goal across Claude Code, Codex, Antigravity, and pi in isolated Git worktrees, with "Just me & the lead" folding internal chatter',
      'Six one-click "Hand to Main agent" entry points plus built-in Issues & Todos so routine supervision stays off your plate',
      'Cron and local auto-fire Automations run shell prechecks first—skipping no-op ticks at zero LLM cost and folding skips into ×N',
    ],
    command: 'very-happy auto create --name triage --cron "*/15 * * * *" --tz UTC --precheck-shell "./has-new.sh" --send-main-agent --prompt "Triage new items"',
    docHref: '/docs/main-agent',
    docLabel: 'See Main agent & briefing',
    subHref: '/docs/automations',
    subLabel: 'Automations & prechecks',
  },
  {
    id: 'projects',
    code: '05',
    Icon: FolderKanban,
    tag: 'CROSS-MACHINE BRAIN · ARTIFACTS',
    title: 'Personal Global Context, Projects & sandboxed Artifacts',
    summary: 'Write your personal rules and project decisions once so every machine and agent starts aligned—and turn outputs into live, versioned HTML/SVG/Markdown Artifacts you can inspect on any device.',
    surface: 'Personal Global Context · Project instructions & log · Artifacts v2 (20 versions · /a/ links)',
    highlights: [
      'Cross-machine Personal Global Context + Project Markdown instructions auto-inject across Claude, Codex, Antigravity, Gemini, and pi without touching Git',
      'Append-only decision and handoff logs keep long-running initiatives coherent without waking idle sessions',
      'Artifacts v2 renders interactive HTML apps, diagrams, and reports inside an isolated CSP sandbox with revocable /a/ share links',
    ],
    command: 'very-happy artifact publish ./report.html --title "Latency benchmark"',
    docHref: '/docs/projects',
    docLabel: 'Read Projects & memory',
    subHref: '/docs/artifacts',
    subLabel: 'Read Artifacts v2 guide',
  },
  {
    id: 'collaboration',
    code: '06',
    Icon: Users,
    tag: 'OPTIONAL · LIGHTWEIGHT MULTIPLAYER',
    title: 'Personal Space first—lightweight team space when needed',
    summary: 'Team features stay strictly out of your way until you opt in. Your private Personal Space never migrates, while sharing links, audited handover, and progressive Org Spaces remain one switch away.',
    surface: 'Dual-Space isolation · progressive Basic → +Chat → +Issues · /s/ links · audited Can-operate handover',
    highlights: [
      'Personal sessions, connected machines, and Personal Global Context stay private—Org delegated turns strip personal context automatically',
      'Start lightly: redacted /s/ read-only links, real-name co-chat, audited Can-operate terminal handover, or ask a teammate’s skill-tagged Bot',
      'Self-host the exact same MIT Docker stack with OIDC SSO, global model channels, request-tagged feedback export, and non-blocking audit logs',
    ],
    command: '# Personal by default; join an Org in place via /join/<slug> or Share → People',
    docHref: '/docs/organizations',
    docLabel: 'Explore lightweight Org space',
    subHref: '/docs/sharing',
    subLabel: 'Sharing & audited handover',
  },
];

const CAPABILITIES_ZH: readonly CapabilityEntry[] = [
  {
    id: 'work-anywhere',
    code: '01',
    Icon: MonitorSmartphone,
    tag: '极致 WORK ANYWHERE · 无桌面客户端',
    title: '浏览器与手机 PWA 工作台，叠加快捷跨机 CLI 接入',
    summary: '不装笨重的本地客户端。任意设备打开 Web/PWA 就是分空间多标签桌面级工作台，随时切入持久 tmux 终端，或从另一台已配对电脑的本地终端直连。',
    surface: 'Web / PWA 多标签 Workbench · 持久 tmux 终端 · 8 MB 文件直传 · 跨机 CLI terminal attach',
    highlights: [
      '浏览器里原生拥有分空间多标签页与独立草稿，Service Worker 秒级更新，彻底摆脱 Electron 绑定与应用商店审核延迟',
      '支持沉浸式 Web 终端，并在同账号另一台电脑的本地终端直接 very-happy terminal attach（CLI 0.2.273+，单次临时密钥，Ctrl+] 优雅断开）',
      '移动端 PWA 一等公民体验：主屏推送通知、44px 触控热区、按住说话语音输入与下拉松手重连',
    ],
    command: 'very-happy terminal list && very-happy terminal attach MACHINE/TERMINAL',
    docHref: '/docs/terminals',
    docLabel: '查看 Web 终端与跨机接入',
    subHref: '/docs/keyboard',
    subLabel: '键盘与 PWA 手册',
  },
  {
    id: 'agents',
    code: '02',
    Icon: Bot,
    tag: '6+ 编程 AGENT · 统一结构化工作台',
    title: '主流编程 Agent 齐聚同一个结构化工作台',
    summary: '在同一界面深度驱动 Claude Code、Codex、Antigravity（agy）与原生 pi RPC，同时覆盖 Gemini CLI、DeepSeek Harness（dsh）与 OpenClaw，统一呈现工具 Diff 卡片，并在受支持运行时提供运行中 Steer、按消息分叉与崩溃恢复。',
    surface: 'Claude SDK · Codex app-server · Antigravity & Gemini ACP · 原生 pi RPC · tmux 终端',
    highlights: [
      '在网页机器页一键安装或升级 Claude Code、Codex、Gemini CLI 与 pi（用户态 npm，绝不调用 sudo）',
      '支持运行中 Fork 或指定消息前分叉（Claude / Codex / agy）、带附件编辑重试，以及原地切换模型与 API 凭据',
      '跨主流运行时支持独立 Git worktree、/btw 侧聊、可编辑草稿与交互式问题卡片',
    ],
    command: 'very-happy spawn --agent agy --dir ~/code/app --prompt "审查登录链路"',
    docHref: '/docs/sessions',
    docLabel: '查看 Agent 会话指南',
  },
  {
    id: 'plugins',
    code: '03',
    Icon: Puzzle,
    tag: '插件护城河 · 小内核大外延',
    title: '本地穿透、免 VPN 的 Web 插件让内核永远轻快',
    summary: '内核专注个人潜能挖掘，所有好用的垂直工具都以本地 Web 插件形态上线——经由 daemon 安全穿透到桌面浏览器与手机 PWA，零 VPN、零公网端口、零证书配置。',
    surface: '一键官方插件 · 侧栏角标 · 独立源 *.p.<host> 面板 · 手机决策卡 · 会话顶栏挂件',
    highlights: [
      '在「设置 → 插件」一键安装 4 个 SHA-256 校验官方插件（GitHub PR 监控、GPU 与任务监控、发布审批门禁、Hello Board），由 daemon 自动托管启停',
      '全屏面板通过 server → daemon → 127.0.0.1 在独立沙箱源渲染，出门在外用手机也能直接操作家里或公司机器上的本地工具',
      '每项权限均须登录真人逐条审批；让 Agent 加载 skills/very-happy-plugins/SKILL.md 与 docs/plugin-ui.md，几分钟现写专属个人工具',
    ],
    command: '# 设置 → 插件 → 官方插件一键安装，或手动登记自定义本地插件：\nvery-happy plugin add ./vh-plugin.json && very-happy plugin doctor <id>',
    docHref: '/docs/plugins',
    docLabel: '深入了解插件平台',
  },
  {
    id: 'main-agent',
    code: '04',
    Icon: Clock,
    tag: '一人军团 · 极高杠杆',
    title: '并行 Agent Teams、主 Agent 与「需要我决策」收件箱',
    summary: '把一个人的产出放大十倍，且告别巡视几十个标签页：Agent Teams 在最多 32 个隔离 worktree 并行推进，主 Agent 统筹收尾，只有需要拍板的事才进入汇报板。',
    surface: 'Agent Teams（32 worktree）· /main-agent · 决策汇报板 · 零成本预检 Automations',
    highlights: [
      'Teams 跨 Claude Code、Codex、Antigravity 与 pi 并行拆解目标，「只看我和负责人」折叠内部流转噪音',
      '全站 6 处「交给主 agent」快捷入口叠加内置 Issues 与待办，让繁琐巡检不再占用注意力',
      'Cron 与本地事件触发 Automations 支持前置检查脚本：无事可做零大模型成本静默折叠为 ×N',
    ],
    command: 'very-happy auto create --name triage --cron "*/15 * * * *" --tz UTC --precheck-shell "./has-new.sh" --send-main-agent --prompt "梳理新事项"',
    docHref: '/docs/main-agent',
    docLabel: '了解主 Agent 与汇报板',
    subHref: '/docs/automations',
    subLabel: '自动化与前置检查',
  },
  {
    id: 'projects',
    code: '05',
    Icon: FolderKanban,
    tag: '跨机大脑 · 实时产物',
    title: '个人全局上下文、项目记忆与沙箱 Artifacts',
    summary: '个人规则与项目决定写一次，自动注入所有机器和 Agent；把输出直接发布为可交互、可对比多版本的沙箱 HTML/SVG/Markdown 产物，任意屏幕随时查看。',
    surface: 'Personal Global Context · 项目说明与决策日志 · Artifacts v2（20 版本 · /a/ 链接）',
    highlights: [
      '跨机 Personal Global Context 与项目 Markdown 说明自动注入 Claude、Codex、Antigravity、Gemini 与 pi，不触碰 Git 历史',
      '追加式 decision / handoff 日志沉淀长期脉络，绝不唤醒空闲会话',
      'Artifacts v2 在严格隔离的 CSP 沙箱中实时渲染交互页与架构图，支持一键生成可撤销的 /a/ 公开链接',
    ],
    command: 'very-happy artifact publish ./report.html --title "延迟基准测试报告"',
    docHref: '/docs/projects',
    docLabel: '阅读项目与共享记忆',
    subHref: '/docs/artifacts',
    subLabel: '阅读 Artifacts v2 指南',
  },
  {
    id: 'collaboration',
    code: '06',
    Icon: Users,
    tag: '按需轻协作 · 个人优先',
    title: '个人空间永远私密，需要组队时轻量切入',
    summary: '团队功能退居第二幕、绝不打扰个人工作流。私密个人空间零迁移；需要时一键生成脱敏链接、发起受审终端接手，或按需启用渐进式轻量组织空间。',
    surface: 'Personal / Org 双空间隔离 · 渐进式 Basic → +Chat → +Issues · /s/ 链接 · 受审终端接管',
    highlights: [
      '个人会话、已连接机器与 Personal Global Context 默认严格隔离，组织委派回合自动剥离个人上下文',
      '按需使用脱敏 /s/ 只读链接、同服实名共聊、限时留痕 Can operate 接管，或按技能 @队友的 Bot',
      '同样一套 MIT Docker 镜像支持企业自托管：OIDC 单点登录、全局模型渠道、请求打标反馈导出与非阻塞审计旁路',
    ],
    command: '# 默认纯个人空间；需要协作时通过 /join/<slug> 原地加入组织，或在会话点「分享」',
    docHref: '/docs/organizations',
    docLabel: '了解轻量组织空间',
    subHref: '/docs/sharing',
    subLabel: '实时分享与终端接手',
  },
];

export function CapabilityAtlas() {
  const { language } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const items = zh ? CAPABILITIES_ZH : CAPABILITIES_EN;
  const [selectedIndex, setSelectedIndex] = useState(0);
  const current = items[selectedIndex] ?? items[0]!;

  return (
    <section className="cap-atlas" id="capabilities" aria-labelledby="cap-atlas-title">
      <header className="cap-atlas-head">
        <div>
          <div className="eyebrow">{zh ? '能力架构 // 小内核 · 插件护城河 · 轻协作' : 'CAPABILITY ATLAS // SMALL CORE · PLUGIN MOAT · OPTIONAL TEAM'}</div>
          <h2 id="cap-atlas-title">
            {zh ? '内核专注个人潜能' : 'Built for extreme personal leverage.'}
            <br />
            <span>{zh ? '好用的能力以插件生长' : 'Extended by local-to-anywhere plugins.'}</span>
          </h2>
        </div>
        <p>
          {zh
            ? '我们拒绝把工作台做成笨重的桌面客户端或企业套件：内核把跨机多 Agent、无客户端 Work Anywhere 与跨机记忆做到极致，垂直工具统一通过本地直通 Web 插件上线，团队协作仅作为零打扰的第二幕按需开启。'
            : 'No heavy desktop client and no bloated enterprise suite: a calm core built to maximize one engineer’s leverage across every machine and screen, a local-to-anywhere Web Plugin moat for specialized tools, and lightweight team spaces only when you ask for them.'}
        </p>
      </header>

      <div className="cap-atlas-frame">
        <div className="cap-atlas-list" role="group" aria-label={zh ? '选择核心能力查看详情' : 'Select a core capability to inspect'}>
          {items.map((item, index) => {
            const active = index === selectedIndex;
            const Icon = item.Icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`cap-atlas-row${active ? ' is-active' : ''}`}
                aria-pressed={active}
                aria-controls="cap-atlas-inspector"
                onClick={() => setSelectedIndex(index)}
              >
                <span className="cap-atlas-code mono">{item.code}</span>
                <span className="cap-atlas-row-body">
                  <span className="cap-atlas-row-tag mono">{item.tag}</span>
                  <strong>{item.title}</strong>
                </span>
                <Icon size={16} className="cap-atlas-row-icon" aria-hidden="true" />
              </button>
            );
          })}
        </div>

        <article id="cap-atlas-inspector" className="cap-atlas-detail" aria-live="polite">
          <div className="cap-atlas-detail-bar mono">
            <span><i aria-hidden="true" /> {current.code} // {current.tag}</span>
            <span>{zh ? '已上线能力' : 'SHIPPED'}</span>
          </div>
          <div className="cap-atlas-detail-body">
            <h3>{current.title}</h3>
            <p className="cap-atlas-summary">{brandText(current.summary, BRAND)}</p>
            <div className="cap-atlas-surface mono">{current.surface}</div>
            <ul className="cap-atlas-points">
              {current.highlights.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
            <pre className="cap-atlas-cmd mono"><code>{current.command}</code></pre>
            <div className="cap-atlas-actions">
              <Link className="cap-atlas-cta" to={current.docHref}>
                {current.docLabel} <ArrowRight size={15} />
              </Link>
              {current.subHref && current.subLabel && (
                <Link className="cap-atlas-sublink" to={current.subHref}>
                  {current.subLabel} <ArrowRight size={14} />
                </Link>
              )}
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
