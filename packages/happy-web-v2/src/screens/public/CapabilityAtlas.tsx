import { useState } from 'react';
import {
  ArrowRight,
  Bot,
  Clock,
  FolderKanban,
  Layers,
  Puzzle,
  Share2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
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
}

const CAPABILITIES_EN: readonly CapabilityEntry[] = [
  {
    id: 'agents',
    code: '01',
    Icon: Bot,
    tag: '6+ AGENTS · NATIVE PARITY',
    title: 'Every major coding agent in one structured surface',
    summary: 'Run Claude Code, Codex, Antigravity (agy), Gemini CLI, pi, DeepSeek Harness (dsh), and OpenClaw with structured tool cards, file diffs, live Steer, and crash recovery.',
    surface: 'Claude SDK · Codex app-server · Antigravity & Gemini ACP · pi RPC · tmux TTY',
    highlights: [
      'One-click install or upgrade for Claude Code, Codex, Gemini CLI, and pi from the Web machine screen—user-level npm, never sudo',
      'Fork a running conversation mid-turn, edit or retry prompts with attachments, and switch custom API accounts or models per session',
      'Isolated Git worktree sessions and answerable question cards across supported harnesses',
    ],
    command: 'very-happy spawn --agent agy --dir ~/code/app --prompt "Audit auth flow"',
    docHref: '/docs/sessions',
    docLabel: 'Explore agent conversations',
  },
  {
    id: 'projects',
    code: '02',
    Icon: FolderKanban,
    tag: 'SHARED CONTEXT · CROSS-MACHINE',
    title: 'Projects keep parallel sessions on the same page',
    summary: 'Group conversations, teams, and Web terminals across machines around one goal—with shared instructions written once and an append-only decision and handoff log.',
    surface: 'Project tree sidebar · shared instructions · decision & handoff log · batch actions',
    highlights: [
      'Claude Code, Codex, Antigravity, Gemini, and pi receive project instructions automatically and get a quiet one-line delta when instructions change',
      'Agents record durable decisions, findings, and handoffs without waking idle sessions or touching your Git history',
      'Desktop-style Shift / Cmd multi-select moves sessions into projects, summarizes, or wraps up batches in one click',
    ],
    command: 'very-happy spawn --project <project-id> --agent codex --dir ~/code/app --prompt "Verify rollback"',
    docHref: '/docs/projects',
    docLabel: 'Read the Projects guide',
  },
  {
    id: 'main-agent',
    code: '03',
    Icon: Clock,
    tag: 'META-AGENT · BRIEFING INBOX',
    title: 'Main agent and a Needs-You decision inbox',
    summary: 'Hand off any conversation, file, terminal, or batch of sessions to your Main agent—and review only failed, waiting, or escalated items on the Briefing board.',
    surface: '/main-agent · Briefing board · Issues tracker · hold-to-talk voice input',
    highlights: [
      'Six one-click "Hand to Main agent" entry points across Briefing cards, failed automation runs, Issue details, Team headers, notification bars, and file previews',
      'Main agent inspects sessions, delegates to Teams, tracks built-in Issues and external Todos, and drafts wrap-ups or handoffs',
      'No-op background checks fold into a single quiet line; only real approvals and decisions ring your badge',
    ],
    command: 'very-happy auto runs --attention   # inspect items waiting for your decision',
    docHref: '/docs/main-agent',
    docLabel: 'See Main agent & briefing',
  },
  {
    id: 'artifacts',
    code: '04',
    Icon: Layers,
    tag: 'SANDBOXED PREVIEW · VERSIONED',
    title: 'Live Artifacts you can preview, version, and share',
    summary: 'Agents publish interactive HTML widgets, architecture diagrams, SVG/Mermaid visuals, and Markdown reports straight into a sandboxed side panel or public link.',
    surface: 'artifact_publish MCP · isolated CSP frame · version history · /a/<link> sharing',
    highlights: [
      'Every harness gets artifact_publish, artifact_get, and artifact_list out of the box—plus the very-happy artifact CLI',
      'Compare versions side by side in the session panel or full-screen /artifacts library without leaving your phone or browser',
      'Publish revocable, time-bounded public artifact links (/a/...) rendered inside an isolated origin-locked sandbox',
    ],
    command: 'very-happy artifact publish ./report.html --title "Latency benchmark"',
    docHref: '/docs/artifacts',
    docLabel: 'Read the Artifacts guide',
  },
  {
    id: 'sharing',
    code: '05',
    Icon: Share2,
    tag: 'COLLABORATION · AUDITED HANDOVER',
    title: 'Share a chat, a live terminal, or an entire project',
    summary: 'Invite teammates on the same server to watch live, reply under their own name, or step into an audited, time-limited Can-operate terminal handover.',
    surface: 'Read-only /s/ links · named co-chat · Can-operate handover · whole-project grants',
    highlights: [
      'Four explicit tiers: expiring read-only snapshot/live link, named Can-send participant, or audited Can-operate shell/approval access',
      'Share an individual Web terminal (view-only or operate) or an entire Project including its teams, instructions, and future sessions',
      'Every shared message records sender attribution; revoke any link or grant with one click',
    ],
    command: '# In any session, terminal, or project: Share → People or Copy expiring link',
    docHref: '/docs/sharing',
    docLabel: 'Read the Sharing guide',
  },
  {
    id: 'automations-plugins',
    code: '06',
    Icon: Puzzle,
    tag: 'CRON + PRECHECK · WEB PLUGINS',
    title: 'Zero-noise Automations and local Web Plugins',
    summary: 'Schedule cron jobs or trigger runs via local CLI fire with lightweight prechecks—and extend the UI with permission-gated local Web Plugins.',
    surface: 'very-happy auto · non-zero precheck folding · /plugin/v1 sandboxed panels & cards',
    highlights: [
      'Precheck scripts skip no-op ticks (any non-zero exit) before waking an LLM; consecutive skips fold into one ×N row',
      'Sticky keys continue the same conversation across triggers instead of cluttering your sidebar',
      'Local programs register sidebar badges, sandboxed *.p.<host> panels, decision cards, and session widgets—start from 4 official plugins or build your own with skills/very-happy-plugins',
    ],
    command: 'very-happy auto create --name triage --cron "*/15 * * * *" --tz UTC --precheck-shell "./has-new.sh" --precheck-output --send-main-agent --prompt "Triage new items"',
    docHref: '/docs/automations',
    docLabel: 'Explore Automations & Plugins',
  },
];

const CAPABILITIES_ZH: readonly CapabilityEntry[] = [
  {
    id: 'agents',
    code: '01',
    Icon: Bot,
    tag: '6+ AGENT · 原生体验对齐',
    title: '主流编程 Agent 齐聚同一个结构化工作台',
    summary: '在同一界面运行 Claude Code、Codex、Antigravity（agy）、Gemini CLI、pi、DeepSeek Harness（dsh）与 OpenClaw，统一呈现工具结果卡、代码 Diff、运行中插话（Steer）与崩溃恢复。',
    surface: 'Claude SDK · Codex app-server · Antigravity & Gemini ACP · pi RPC · tmux 终端',
    highlights: [
      '在网页机器页一键安装或升级 Claude Code、Codex、Gemini CLI 与 pi（用户态 npm，绝不调用 sudo）',
      '支持会话运行中随时 Fork 分支、带附件编辑或重试提问，以及按会话切换自定义 API 账号与模型',
      '跨主流 runner 支持独立 Git worktree 隔离会话与可交互问题卡片',
    ],
    command: 'very-happy spawn --agent agy --dir ~/code/app --prompt "审查登录链路"',
    docHref: '/docs/sessions',
    docLabel: '查看 Agent 会话指南',
  },
  {
    id: 'projects',
    code: '02',
    Icon: FolderKanban,
    tag: '共享上下文 · 跨机器协同',
    title: '用项目（Projects）让并行会话共享同一套记忆',
    summary: '把跨机器的对话、团队和 Web 终端归入同一项目：一次编写项目说明，自动同步给新会话，并用追加式日志沉淀关键决策与交接。',
    surface: '项目树侧栏 · 共享说明自动注入 · 决策与交接日志 · 批量操作',
    highlights: [
      'Claude Code、Codex、Antigravity、Gemini 与 pi 新建会话自动注入项目说明，说明更新时下一轮静默附带一行变更提示',
      'Agent 可记录跨会话 decision / handoff，绝不唤醒空闲会话，也不触碰你的代码分支与 Git 历史',
      '桌面级 Shift / ⌘ 多选可一键批量移入项目、汇总进展或收尾交接',
    ],
    command: 'very-happy spawn --project <project-id> --agent codex --dir ~/code/app --prompt "验证回滚路径"',
    docHref: '/docs/projects',
    docLabel: '阅读项目指南',
  },
  {
    id: 'main-agent',
    code: '03',
    Icon: Clock,
    tag: '全局主 AGENT · 决策汇报板',
    title: '主 Agent 总控与「需要我决策」收件箱',
    summary: '把任意对话、文件、终端或多选会话一键交给主 Agent 跟进；后台任务与团队平时安静运行，只有失败、超时或待拍板事项才进入汇报板。',
    surface: '/main-agent 全屏页 · 汇报板 · 内置 Issues 与外部待办 · 按住说话语音输入',
    highlights: [
      '汇报板卡片、失败自动化记录、Issue 详情、团队页头、通知落地条与文件预览内置 6 处「交给主 agent」快捷入口',
      '主 Agent 可跨机器巡检会话、委派 Teams、创建与跟进 Issues / 待办，并生成收尾总结或交接文档',
      '无事发生的巡检唤醒自动折叠为单行记录，只有真正需要你审批或拍板时才点亮徽标',
    ],
    command: 'very-happy auto runs --attention   # 查看当前等你拍板的运行项',
    docHref: '/docs/main-agent',
    docLabel: '了解主 Agent 与汇报板',
  },
  {
    id: 'artifacts',
    code: '04',
    Icon: Layers,
    tag: '沙箱实时预览 · 多版本对比',
    title: 'Artifacts v2：实时预览、版本回溯与公开分享',
    summary: 'Agent 生成的交互式 HTML 面板、架构图、SVG / Mermaid 图表与 Markdown 报告可直接呈现在右侧沙箱面板中，并一键生成可撤销的分享链接。',
    surface: 'artifact_publish MCP · 独立源 CSP 沙箱 · 多版本历史 · /a/<link> 公开页',
    highlights: [
      '所有受管 Agent 原生内置 artifact_publish / get / list 工具，并配套 very-happy artifact CLI',
      '在会话侧栏或 /artifacts 全屏库中随时切换历史版本，手机端同样自适应浏览',
      '支持生成带有效期的公开只读链接（/a/...），在严格隔离的沙箱域名中安全渲染',
    ],
    command: 'very-happy artifact publish ./report.html --title "延迟基准测试报告"',
    docHref: '/docs/artifacts',
    docLabel: '阅读 Artifacts 指南',
  },
  {
    id: 'sharing',
    code: '05',
    Icon: Share2,
    tag: '多人协作 · 受审终端接手',
    title: '把单条对话、实时终端或整个项目分享给同伴',
    summary: '可发给任何人限时只读链接，也可授权同服成员实名参与对话，或在限定时间内接手操作你的终端与文件（全程留痕可随时收回）。',
    surface: '/s/ 只读脱敏链接 · 实名同聊（Can send）· 限时接管（Can operate）· 整项目共享',
    highlights: [
      '四档清晰权限：可过期只读链接、实名发消息协同、限时受审的终端/文件/审批接管，以及整个项目（含团队与后续新增会话）共享',
      '服务端对公开分享链接自动剥离思考过程与敏感凭据，并记录每条协作消息的真实发送方身份',
      '随时一键撤销任意分享链接或协作者权限，立即断开访问',
    ],
    command: '# 在任意会话、终端或项目页点击：分享 → 指定成员 或 复制限时只读链接',
    docHref: '/docs/sharing',
    docLabel: '阅读分享与接手指南',
  },
  {
    id: 'automations-plugins',
    code: '06',
    Icon: Puzzle,
    tag: '定时前置检查 · 本地 WEB 插件',
    title: '零噪音自动化（Automations）与本地 Web 插件',
    summary: '用 Cron 或本机命令触发 Agent 与脚本，靠轻量 Precheck 在无事可做时零成本跳过；还能把你机器上的程序接入侧栏徽标、独立面板与决策卡。',
    surface: 'very-happy auto · 非零预检静默折叠 · /plugin/v1 逐权限审批沙箱面板',
    highlights: [
      '前置检查（Precheck）非零退出时绝不唤醒大模型，连续跳过自动折叠为一行 ×N 记录',
      'Sticky Key 让多次触发自动续接同一个长会话，不把侧栏刷满碎片对话',
      'Web Plugins v1 支持侧栏徽标、独立子域沙箱面板、决策卡与会话小组件——内置 4 个官方插件并附带 skills/very-happy-plugins 让 Agent 几分钟现写插件',
    ],
    command: 'very-happy auto create --name triage --cron "*/15 * * * *" --tz UTC --precheck-shell "./has-new.sh" --precheck-output --send-main-agent --prompt "梳理新事项"',
    docHref: '/docs/automations',
    docLabel: '查看自动化与插件指南',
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
          <div className="eyebrow">{zh ? '全栈能力图谱 // 远不止远程终端' : 'CAPABILITY ATLAS // FAR BEYOND A REMOTE SHELL'}</div>
          <h2 id="cap-atlas-title">
            {zh ? '从单次对话到多机自动化' : 'From one prompt to autonomous fleets.'}
            <br />
            <span>{zh ? '一套界面全部打通' : 'Built into one console.'}</span>
          </h2>
        </div>
        <p>
          {zh
            ? '过去几个月的密集迭代已将 Very Happy 打磨为完整的 Agent 操作系统：支持 6+ 主流 Agent 原生能力、项目共享记忆、主 Agent 汇报收件箱、实时产物沙箱、多人接手协作与本地插件扩展。'
            : 'Months of rapid shipping turned Very Happy into a complete operating surface for coding agents: native parity across 6+ harnesses, shared project memory, a Main agent decision inbox, live sandboxed Artifacts, audited team handover, and local Web plugins.'}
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
            <p className="cap-atlas-summary">{current.summary}</p>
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
              {current.id === 'automations-plugins' && (
                <Link className="cap-atlas-sublink" to="/docs/plugins">
                  {zh ? '同时查看 Web Plugins 指南' : 'Also read Web Plugins'} <ArrowRight size={14} />
                </Link>
              )}
            </div>
          </div>
        </article>
      </div>
    </section>
  );
}
