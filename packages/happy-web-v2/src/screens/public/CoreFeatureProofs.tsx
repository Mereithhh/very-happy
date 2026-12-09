import { useId, useMemo, useState, type FormEvent } from 'react';
import {
  Check,
  Server,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import { usePublicI18n } from '../../i18n/publicI18n';
// Picker directly, not SelectMenu: that wrapper pulls the app's `@/text`.
import { Picker, type PickerText } from '@/ui/picker/Picker';

// These are the authenticated product's visual contracts. This public proof
// keeps only local demo state, so it never imports auth, sync, storage, or socket
// code into anonymous routes.
import '../sessions/newsession.css';
import './coreFeatureProofs.css';

type AgentKey = 'claude' | 'codex' | 'agy' | 'gemini' | 'pi' | 'dsh' | 'openclaw';

const AGENTS: readonly AgentKey[] = ['claude', 'codex', 'agy', 'gemini', 'pi', 'dsh', 'openclaw'];

const MACHINES = [
  { id: 'workstation', label: 'workstation', detail: 'online' },
  { id: 'build-server', label: 'build-server', detail: 'online' },
] as const;

const PATHS = ['~/code/very-happy', '~/code/site'] as const;

const AGENT_FACTS: Record<AgentKey, { status: string; detail: string }> = {
  claude: {
    status: 'FIRST-CLASS · SDK + MIRROR',
    detail: 'Structured Claude conversation, terminal mirror, tools, diffs, Artifacts, and live permissions.',
  },
  codex: {
    status: 'FIRST-CLASS · APP-SERVER',
    detail: 'Native Codex runner with Steer, edit/retry, custom API accounts, extended context, and worktrees.',
  },
  agy: {
    status: 'FIRST-CLASS · NATIVE ACP',
    detail: 'Antigravity CLI over per-session ACP with Google login or custom API key, native fork, live permissions, and Agent Teams.',
  },
  gemini: {
    status: 'FIRST-CLASS · ACP',
    detail: 'Upgraded Gemini CLI --acp streaming runner with session recovery, default model picker, and custom gemini-api accounts.',
  },
  pi: {
    status: 'FIRST-CLASS · MANAGED RUNNER',
    detail: 'Managed pi runner with live Steer, extension question cards, sub-agent cards, model/effort picker, and crash recovery.',
  },
  dsh: {
    status: 'SHIPPED · BUILT-IN ACP',
    detail: 'DeepSeek Harness over its built-in ACP server with per-machine API key or custom base URL and automatic ~80% compaction.',
  },
  openclaw: {
    status: 'GATEWAY ADAPTER',
    detail: 'Connects to a configured local OpenClaw gateway over its own protocol—not ACP.',
  },
};

const AGENT_FACTS_ZH: Record<AgentKey, { status: string; detail: string }> = {
  claude: {
    status: '一等公民 · SDK + 终端镜像',
    detail: '结构化 Claude 对话、终端双向镜像、工具/Diff 卡片、Artifacts 与实时权限模式切换。',
  },
  codex: {
    status: '一等公民 · APP-SERVER',
    detail: '原生 Codex runner，支持运行中 Steer、带附件编辑重试、自定义 API 账号、扩展上下文与独立 worktree。',
  },
  agy: {
    status: '一等公民 · 原生 ACP',
    detail: '每会话独立 Antigravity ACP 进程，支持本机 Google 登录或自定义 API Key、原生 fork、实时切权限与 Agent Teams。',
  },
  gemini: {
    status: '一等公民 · ACP',
    detail: '升级版 Gemini CLI --acp 流式 runner，支持会话 ID 恢复、默认模型选择与自定义 gemini-api 账号。',
  },
  pi: {
    status: '一等公民 · 托管 RUNNER',
    detail: '托管 pi runner，支持运行中 Steer、扩展问题卡、子代理卡片、模型/思考档位选择与崩溃恢复。',
  },
  dsh: {
    status: '已上线 · 内置 ACP',
    detail: '基于内置 ACP 运行 DeepSeek Harness，支持按机器配置 API Key 或自定义网关及约 80% 占用自动压缩。',
  },
  openclaw: {
    status: '本地网关适配器',
    detail: '通过 OpenClaw 原生协议连接本机已配置的本地 gateway（非 ACP）。',
  },
};

// same wording as the app's `picker.*` keys
const PICKER_TEXT_EN: PickerText = { search: 'Search…', empty: 'No matches', loading: 'Loading…', retry: 'Retry', required: 'Choose an option' };
const PICKER_TEXT_ZH: PickerText = { search: '搜索…', empty: '没有匹配的选项', loading: '加载中…', retry: '重试', required: '需要选择一项' };

function NewSessionProof({ titleId }: { titleId: string }) {
  const { language } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const machineId = useId();
  const directoryId = useId();
  const instructionId = useId();
  const [machine, setMachine] = useState<(typeof MACHINES)[number]['id']>('workstation');
  const [directory, setDirectory] = useState<string>(PATHS[0]);
  const [agent, setAgent] = useState<AgentKey>('codex');
  const [instruction, setInstruction] = useState(zh ? '运行发布检查并汇总所有阻塞项。' : 'Run the release checks and summarize any blocker.');
  const [reviewed, setReviewed] = useState(false);

  const selectedMachine = useMemo(
    () => MACHINES.find((item) => item.id === machine) ?? MACHINES[0],
    [machine],
  );
  const agentFact = (zh ? AGENT_FACTS_ZH : AGENT_FACTS)[agent];

  const markChanged = () => setReviewed(false);

  const onReview = (event: FormEvent) => {
    event.preventDefault();
    if (!directory.trim()) return;
    setReviewed(true);
  };

  return (
    <article className="cfp-card cfp-card--launch" aria-labelledby={titleId}>
      <div className="cfp-copy">
        <div className="cfp-proof-line">
          <span>{zh ? '独立会话' : 'INDIVIDUAL SESSIONS'}</span>
          <span>{zh ? '明确的机器范围' : 'EXPLICIT MACHINE SCOPE'}</span>
        </div>
        <h3 id={titleId}>{zh ? '选好机器、路径和 Agent，然后开始' : 'Pick the machine, path, and agent. Then start.'}</h3>
        <p>
          {zh ? '试试下方真实启动器契约（本地脱敏演示，不会连接任何机器）。支持按会话选择机器、目录、Git worktree、模型与自定义 API 账号。' : 'Try the real launcher contract below (local sanitized demo, no machine connection). Choose the machine, directory, isolated Git worktree, model, or custom API account per session.'}
        </p>
      </div>

      <div className="cfp-surface" data-surface="launcher">
        <div className="cfp-surface-bar" aria-hidden="true">
          <span><i /> {zh ? '真实新建会话界面' : 'REAL NEW-SESSION UI'}</span>
          <span>{zh ? '脱敏演示 · 不会连接' : 'SANITIZED DEMO · NO CONNECTION'}</span>
        </div>

        <form className="ns-card cfp-launcher" onSubmit={onReview}>
          <div className="cfp-ui-kicker">{zh ? '当前 WEB 流程' : 'CURRENT WEB FLOW'}</div>
          <div className="ns-title">{zh ? '新建 Agent 会话' : 'New agent session'}</div>

          <label className="ns-label" id={`${machineId}-label`} htmlFor={machineId}>{zh ? '机器' : 'Machine'}</label>
          <Picker
            id={machineId}
            labelledBy={`${machineId}-label`}
            label={zh ? '机器' : 'Machine'}
            size="md"
            className="cfp-machine-select"
            value={machine}
            onChange={(next) => {
              setMachine(next);
              markChanged();
            }}
            options={MACHINES.map((item) => ({ value: item.id, label: item.label, meta: item.detail }))}
            text={zh ? PICKER_TEXT_ZH : PICKER_TEXT_EN}
          />

          <label className="ns-label" htmlFor={directoryId}>{zh ? '目录' : 'Directory'}</label>
          <div className="ns-presets" aria-label={zh ? '示例目录预设' : 'Example directory presets'}>
            {PATHS.map((path) => (
              <button
                key={path}
                type="button"
                className={`ns-preset${directory === path ? ' is-on' : ''}`}
                aria-pressed={directory === path}
                onClick={() => {
                  setDirectory(path);
                  markChanged();
                }}
              >
                <span className="ns-preset-path">{path}</span>
              </button>
            ))}
          </div>
          <div className="ns-path-row">
            <input
              id={directoryId}
              className="ns-input"
              value={directory}
              placeholder="~/code/project"
              onChange={(event) => {
                setDirectory(event.target.value);
                markChanged();
              }}
            />
            <span className="ns-save is-saved" title="Path stays local to the selected machine" aria-hidden="true">
              <Check size={16} />
            </span>
          </div>

          <fieldset className="cfp-agent-fieldset">
            <legend className="ns-label">Agent</legend>
            <div className="ns-agents">
              {AGENTS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`ns-agent${agent === item ? ' is-on' : ''}`}
                  aria-pressed={agent === item}
                  onClick={() => {
                    setAgent(item);
                    markChanged();
                  }}
                >
                  {item}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="cfp-agent-fact" aria-live="polite" aria-atomic="true">
            <span>{agentFact.status}</span>
            <p>{agentFact.detail}</p>
          </div>

          <label className="ns-label" htmlFor={instructionId}>{zh ? '初始指令' : 'Initial instruction'}</label>
          <textarea
            id={instructionId}
            className="ns-input ns-initial"
            value={instruction}
            rows={2}
            onChange={(event) => {
              setInstruction(event.target.value);
              markChanged();
            }}
          />

          <div className="cfp-launch-summary">
            <Server size={14} aria-hidden="true" />
            <span><strong>{agent}</strong> {zh ? '位于' : 'on'} {selectedMachine.label}</span>
            <code>{directory || (zh ? '选择目录' : 'choose a directory')}</code>
          </div>

          <div className="ns-actions">
            <span className="cfp-demo-note">{zh ? '仅交互预览' : 'Interactive preview only'}</span>
            <button className="cfp-launch-button" type="submit" disabled={!directory.trim()}>
              <TerminalSquare size={15} />
              {zh ? '检查启动配置' : 'Review launch'}
            </button>
          </div>

          <div className="cfp-launch-result" data-visible={reviewed} aria-live="polite">
            {reviewed && <><Sparkles size={14} aria-hidden="true" /> {zh ? `选择已就绪。登录后的 App 会在 ${selectedMachine.label} 上创建该会话。` : `Selection ready. The signed-in app would create this session on ${selectedMachine.label}.`}</>}
          </div>
        </form>
      </div>
    </article>
  );
}

export function CoreFeatureProofs() {
  const { language } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const instanceId = useId();
  const sectionTitleId = `${instanceId}-core-feature-proofs-title`;
  const launchTitleId = `${instanceId}-launch-proof-title`;
  return (
    <section id="proofs" className="cfp" aria-labelledby={sectionTitleId}>
      <header className="cfp-heading">
        <div>
          <div className="cfp-eyebrow">{zh ? '普通会话 // 照常使用' : 'ORDINARY CONVERSATIONS // ALWAYS AVAILABLE'}</div>
          <h2 id={sectionTitleId}>{zh ? '一个任务，一个 Agent，也很好' : 'One task. One agent. Your choice.'}</h2>
        </div>
        <p>
          {zh ? '团队是按需使用的能力，普通对话和终端随时独立使用。Web 启动器支持 Claude Code、Codex、Antigravity（agy）、Gemini CLI、pi、DeepSeek Harness（dsh）与 OpenClaw，还能在机器页一键安装缺失的 CLI。' : 'Teams are optional—ordinary conversations and terminals work independently. The Web launcher supports Claude Code, Codex, Antigravity (agy), Gemini CLI, pi, DeepSeek Harness (dsh), and OpenClaw, with one-click CLI install on the machine page.'}
        </p>
      </header>

      <div className="cfp-grid">
        <NewSessionProof titleId={launchTitleId} />
      </div>
    </section>
  );
}
