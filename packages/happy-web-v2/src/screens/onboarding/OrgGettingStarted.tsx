import { ArrowRight, BookOpen, Bot, Building2, MessageSquare } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@/i18n/useTranslation';
import './teamGettingStarted.css';

export function OrgGettingStarted() {
    const { lang } = useTranslation();
    const zh = lang.toLowerCase().startsWith('zh');
    return (
        <section className="team-start" aria-label={zh ? '组织协作与全局上下文' : 'Organizations & Global Context'}>
            <h2>{zh ? '组织协作与跨机器全局上下文' : 'Organizations & Cross-Machine Global Context'}</h2>
            <div className="team-start__features">
                <article>
                    <h3><Building2 size={22} aria-hidden="true" />{zh ? '原地认领与人 × Agent 混合群聊' : 'In-place org claiming & mixed rooms'}</h3>
                    <ol className="team-start__flow">
                        <li><Building2 size={18} aria-hidden="true" /><span>{zh ? '打开管理员分享的 /join/<slug> 链接原地加入组织，个人会话与机器保持私有' : 'Open your org\'s /join/<slug> link to join in place while keeping personal sessions and machines private'}</span></li>
                        <li><Bot size={18} aria-hidden="true" /><span>{zh ? '将你的一台或多台机器注册为命名 @agent（支持离线切备机或排队）' : 'Register your machines as a named @agent with multi-machine failover or offline queuing'}</span></li>
                        <li><MessageSquare size={18} aria-hidden="true" /><span>{zh ? '在组织协作群里 @handle 派发任务，随时点开只读工作会话查看过程' : 'Mention @handle in an org room to dispatch work and inspect read-only session cards'}</span></li>
                    </ol>
                    <Link to="/orgs">{zh ? '打开组织协作' : 'Open Organizations'}<ArrowRight size={15} /></Link>
                </article>
                <article>
                    <h3><BookOpen size={22} aria-hidden="true" />{zh ? '三层全局上下文（跨机器 · 跨 Harness）' : '3-layer global context (cross-machine & harness)'}</h3>
                    <p>
                        {zh
                            ? '维护一次个人全局规则（Settings → 全局上下文）与组织手册，自动注入你所有机器上的 Claude Code、Codex、Gemini、pi 和 Antigravity 会话，无需手动同步本地 dotfiles。'
                            : 'Maintain personal global rules (Settings → Global Context) and org handbooks once; Very Happy injects them automatically across Claude Code, Codex, Gemini, pi, and Antigravity on every machine.'}
                    </p>
                    <Link to="/settings/context">{zh ? '配置全局上下文' : 'Configure Global Context'}<ArrowRight size={15} /></Link>
                </article>
            </div>
            <p className="team-start__limit">
                <Link to="/docs/organizations">{zh ? '阅读组织协作与全局上下文完整文档' : 'Read the Organizations & Global Context guide'}<ArrowRight size={15} /></Link>
            </p>
        </section>
    );
}
