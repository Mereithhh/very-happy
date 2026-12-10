import { ArrowRight } from 'lucide-react';
import { usePublicI18n } from '../../i18n/publicI18n';
import './whyVeryHappy.css';

const VALUE_ROUTES = [
  {
    friction: 'Agents and terminals are scattered across several machines.',
    title: 'One panel holds the fleet.',
    outcome: 'Laptops, Linux dev boxes, and GPU servers gather into one account—close your laptop and server work keeps moving.',
  },
  {
    friction: 'Structured chat is pleasant—until the actual tool needs your hands.',
    title: 'Structured when useful. Native when necessary.',
    outcome: 'Follow structured diffs and mobile approval cards, then step into the same durable tmux TTY whenever raw control matters.',
  },
  {
    friction: 'Leaving the desk makes active work difficult to follow.',
    title: 'Carry the work between screens.',
    outcome: 'Web-first and installable as a PWA with instant updates—no desktop Electron tether or App Store review lag between devices.',
  },
  {
    friction: 'Remote control has to fit your operating model.',
    title: 'Choose the operator—not another silo.',
    outcome: 'Start on Very Happy Cloud, or self-host the same MIT stack with OIDC SSO, global model channels, feedback export, and audited handover.',
  },
] as const;

const VALUE_ROUTES_ZH = [
  { friction: '多台机器上的 Agent 与终端四处分散。', title: '一个面板掌握整个机器群', outcome: '笔记本、Linux 开发机与 GPU 服务器汇入同一账号——合上笔记本，服务器上的任务依然在线推进。' },
  { friction: '结构化对话很顺手——直到真正的工具需要你亲自操作。', title: '适合时用结构化界面，必要时回到原生终端', outcome: '日常看清晰的代码 Diff 与手机端审批卡片，需要底层操作时一键进入同一个持久 tmux 终端。' },
  { friction: '离开桌面后，正在运行的工作很难继续跟进。', title: '让工作跟着你切换屏幕', outcome: 'Web-First 与免商店 PWA 随改随更，没有重型 Electron 桌面绑定或应用商店审核延迟。' },
  { friction: '远程控制必须适配你的运营方式。', title: '选择运营方，而不是再进一个孤岛', outcome: '从 Very Happy Cloud 起步，或自托管同一套 MIT 开源栈，内置 OIDC 登录、全局渠道、反馈导出与审计接手。' },
] as const;

export function WhyVeryHappy() {
  const { language } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const routes = zh ? VALUE_ROUTES_ZH : VALUE_ROUTES;
  return <section className="why-vh" aria-labelledby="why-vh-title">
    <header className="why-vh-head">
      <div>
        <div className="eyebrow">{zh ? '为什么选择 VERY HAPPY // 协作开销收口' : 'WHY VERY HAPPY // OVERHEAD ROUTING'}</div>
        <h2 id="why-vh-title">{zh ? '工作已经够复杂' : 'The work is already complex.'}<br /><span>{zh ? '界面不该再添麻烦' : "The interface shouldn't add to it."}</span></h2>
      </div>
      <p>{zh ? 'Very Happy 不会取代已经好用的机器和工具，它只负责承接它们之间的协作开销。' : 'Very Happy does not replace the machines and tools that already work. It carries the coordination overhead between them.'}</p>
    </header>

    <div className="why-vh-routes" role="list" aria-label={zh ? 'Very Happy 代为承担的繁琐工作' : 'Friction carried by Very Happy'}>
      {routes.map((route, index) => <article className="why-vh-route" role="listitem" key={route.title}>
        <div className="why-vh-friction">
          <span className="mono">{zh ? '阻力' : 'FRICTION'} {String(index + 1).padStart(2, '0')}</span>
          <p>{route.friction}</p>
        </div>
        <div className="why-vh-signal" aria-hidden="true">
          <span className="why-vh-signal-origin" />
          <span className="why-vh-signal-line"><i /></span>
          <ArrowRight size={17} />
        </div>
        <div className="why-vh-outcome">
          <span className="mono">{zh ? 'VERY HAPPY 负责承接' : 'CARRIED BY VERY HAPPY'}</span>
          <h3>{route.title}</h3>
          <p>{route.outcome}</p>
        </div>
      </article>)}
    </div>
    <div className="why-vh-foot mono"><span>{zh ? '保留原有工具' : 'KEEP THE TOOLS'}</span><span>{zh ? '告别反复巡视' : 'LOSE THE PATROL WORK'}</span><strong>{zh ? '人始终掌控' : 'HUMAN IN CONTROL'}</strong></div>
  </section>;
}
