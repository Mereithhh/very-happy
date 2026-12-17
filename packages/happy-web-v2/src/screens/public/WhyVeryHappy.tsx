import { ArrowRight } from 'lucide-react';
import { usePublicI18n } from '../../i18n/publicI18n';
import './whyVeryHappy.css';
import { Link } from 'react-router-dom';
import { getPublicDocs } from './publicContent';
import { docSectionIds } from './docSectionIds';
import { BRAND } from '@/app/brand';

const VALUE_ROUTES = [
  { friction: 'I need to leave while tests are running.', outcome: 'Open the same session on your phone. Review the result and reply while the code stays on your computer.', action: 'Continue on another device' },
  { friction: 'I want a second opinion on a patch.', outcome: 'Let Codex make the change. Open Claude Code in the same project and working directory for a review. Each agent has its own conversation.', action: 'Switch agents in a project' },
  { friction: 'I keep repeating how I like reviews written.', outcome: 'Save a personal preference once. Keep build commands and decisions with the project so another supported agent can pick them up.', action: 'Try a preference' },
  { friction: 'My conversation started outside this workspace.', outcome: 'Import a copy of a local Claude Code chat or fork a Codex thread. You can still open the original in its own tool.', action: 'Import a conversation' },
];

const VALUE_ROUTES_ZH = [
  { friction: '测试还在跑，我得出门了', outcome: '手机打开同一个会话，看测试结果、回复 Agent。代码和进程留在原来的电脑上。', action: '用手机接着聊' },
  { friction: '想换一个 Agent 帮我审代码', outcome: '让 Codex 改好代码，在同一项目和工作目录里新开 Claude Code 会话做审查。两个会话各自保留聊天记录。', action: '在项目里切换工具' },
  { friction: '每次都要重复说我的审查习惯', outcome: '把回复偏好写进个人设置，把构建命令和决定留在项目里。支持的 Agent 开新会话时可以沿用。', action: '试写一条偏好' },
  { friction: '之前的对话还在别的工具里', outcome: '导入本机 Claude Code 对话的副本，或从 Codex 会话分叉。原对话留在原工具里，随时可以回去。', action: '导入已有对话' },
];

export function WhyVeryHappy() {
  const { language, copy } = usePublicI18n();
  const zh = language === 'zh-Hans';
  const routes = zh ? VALUE_ROUTES_ZH : VALUE_ROUTES;
  const { heroTitleA, heroTitleB, heroTitleC, heroTitleD } = copy.landing;
  const titles = [heroTitleA, heroTitleB, heroTitleC, heroTitleD];
  const ids = docSectionIds(getPublicDocs(language).find(doc => doc.slug === 'context')!.sections);
  return <section className="why-vh" id="how-it-works" aria-labelledby="why-vh-title">
    <header className="why-vh-head">
      <div>
        <div className="eyebrow">{BRAND.name} // {zh ? '使用指南' : 'FIELD GUIDE'}</div>
        <h2 id="why-vh-title">{zh ? '手头的工作' : 'Keep going'}<br /><span>{zh ? '接下来怎么做' : 'where you left off.'}</span></h2>
      </div>
      <p>{zh ? '从一个会话开始。选一个你现在想做的事，看看哪些信息能带走，哪些会留在原处。' : 'Start with one session. Pick a task to see what carries over and what stays on the original machine.'}</p>
    </header>

    <div className="why-vh-routes" role="list" aria-labelledby="why-vh-title">
      {routes.map((route, index) => <article className="why-vh-route" role="listitem" key={route.action}>
        <div className="why-vh-friction">
          <span className="mono">{zh ? '场景' : 'TASK'} {String(index + 1).padStart(2, '0')}</span>
          <p>{route.friction}</p>
        </div>
        <div className="why-vh-signal" aria-hidden="true">
          <span className="why-vh-signal-origin" />
          <span className="why-vh-signal-line"><i /></span>
          <ArrowRight size={17} />
        </div>
        <div className="why-vh-outcome">
          <h3>{titles[index]}</h3>
          <p>{route.outcome}</p>
          <Link to={`/docs/context#${ids[index]}`}>{route.action} <ArrowRight size={14} /></Link>
        </div>
      </article>)}
    </div>
    <div className="why-vh-foot mono">
      <a href="#workspace">{zh ? '体验示例工作台' : 'Try the workspace demo'} <ArrowRight size={14} /></a>
      <Link to="/docs/integrations">{zh ? '查看支持的工具' : 'Check agent support'} <ArrowRight size={14} /></Link>
    </div>
  </section>;
}
