import { ArrowRight } from 'lucide-react';
import { BRAND, brandText } from '@/app/brand';
import { usePublicI18n } from '../../i18n/publicI18n';
import './whyVeryHappy.css';

const VALUE_ROUTES = [
  {
    friction: 'Agents, terminals, and personal rules are scattered across machines.',
    title: 'One panel holds the fleet.',
    outcome: 'Laptops, Linux dev boxes, and GPU servers gather into one browser workbench with Workbench Tabs and cross-machine Personal Global Context—close your laptop and server work keeps moving.',
  },
  {
    friction: 'Structured chat is pleasant—until the actual tool needs your hands.',
    title: 'Structured when useful. Native when necessary.',
    outcome: 'Follow structured diffs, live Steer, and mobile approval cards, then step into the same durable tmux TTY in the browser or via cross-machine CLI attach (very-happy terminal attach).',
  },
  {
    friction: 'Leaving the desk—or reaching your own local dashboards—breaks your flow.',
    title: 'Carry the work between screens.',
    outcome: 'Web-first and installable as a PWA with zero desktop client lock-in—plus local-to-anywhere Web Plugins that project local tools and approval cards to your phone with zero VPN.',
  },
  {
    friction: 'You want peak personal speed without migrating into a heavy enterprise suite.',
    title: 'Choose the operator—not another silo.',
    outcome: 'Keep the core personal-first and lean: start in 60 seconds on Cloud or self-host the MIT stack, grow capabilities via plugins, and opt into isolated lightweight team spaces only when needed.',
  },
] as const;

const VALUE_ROUTES_ZH = [
  { friction: '多台机器上的 Agent、终端与个人规范四处分散。', title: '一个面板掌握整个机器群', outcome: '笔记本、Linux 开发机与 GPU 服务器汇入同一个浏览器工作台，叠加多标签 Workbench Tabs 与跨机个人全局上下文——合上笔记本，服务器上的任务依然在线推进。' },
  { friction: '结构化对话很顺手——直到真正的工具需要你亲自操作。', title: '适合时用结构化界面，必要时回到原生终端', outcome: '日常看清晰的代码 Diff、运行中 Steer 与手机审批卡，需要底层控制时一键进入持久 tmux 终端，或从另一台电脑用 very-happy terminal attach 直连。' },
  { friction: '离开桌面后工作断线，本机监控和内部工具在手机上打不开。', title: '让工作与本机工具跟着你切换屏幕', outcome: '坚持无桌面客户端的 Web-First / PWA 随改随更，并借助本地直通 Web 插件把本机面板与审批卡免 VPN 送到手机端。' },
  { friction: '既想把个人潜能拉满，又不想被笨重的企业协作套件绑架。', title: '选择运营方，而不是再进一个孤岛', outcome: '主核永远坚持个人优先、轻快克制：60 秒用 Cloud 或一键 Docker 自托管，垂直能力靠插件生长，团队空间按需轻启且严格隔离。' },
] as const;

export function WhyVeryHappy() {
  const { language } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const routes = zh ? VALUE_ROUTES_ZH : VALUE_ROUTES;
  const brandUpper = BRAND.name.toUpperCase();
  return <section className="why-vh" aria-labelledby="why-vh-title">
    <header className="why-vh-head">
      <div>
        <div className="eyebrow">{zh ? `为什么选择 ${brandUpper} // 极致个人杠杆与插件哲学` : `WHY ${brandUpper} // PERSONAL LEVERAGE & SMALL CORE`}</div>
        <h2 id="why-vh-title">{zh ? '内核极简克制' : 'Keep the core calm.'}<br /><span>{zh ? '把个人潜能激发到极致' : 'Push personal leverage to the extreme.'}</span></h2>
      </div>
      <p>{brandText(zh ? 'Very Happy 不强迫你装桌面客户端，也不逼你切换成重型团队套件：它先让一个人随处掌控所有机器与 Agent，再把好用的工具以插件形式自然长出来。' : 'Very Happy avoids heavy desktop clients and bloated enterprise suites: it puts one engineer in command of every machine and agent from any browser, then lets specialized tools grow as local plugins.')}</p>
    </header>

    <div className="why-vh-routes" role="list" aria-label={brandText(zh ? 'Very Happy 代为承担的繁琐工作' : 'Friction carried by Very Happy')}>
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
          <span className="mono">{zh ? `${brandUpper} 负责承接` : `CARRIED BY ${brandUpper}`}</span>
          <h3>{route.title}</h3>
          <p>{route.outcome}</p>
        </div>
      </article>)}
    </div>
    <div className="why-vh-foot mono"><span>{zh ? '无桌面客户端' : 'ZERO DESKTOP CLIENT'}</span><span>{zh ? '小内核 · 插件生长' : 'SMALL CORE · PLUGIN MOAT'}</span><strong>{zh ? '人始终掌控' : 'HUMAN IN CONTROL'}</strong></div>
  </section>;
}
