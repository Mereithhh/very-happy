import { BackButton } from '@/app/BackButton';
import { ContextDocsEditor } from '@/screens/orgs/ContextDocsEditor';
import '@/screens/orgs/orgs.css';

export function GlobalContextSettings() {
    return (
        <div className="org-page">
            <div className="org-page-inner">
                <div className="org-header-left">
                    <BackButton />
                    <div>
                        <h1 className="org-title">全局上下文（跨机器 · 跨 Harness）</h1>
                        <div className="org-subtitle">
                            配置一次，自动注入到你所有机器上的 Claude / Codex / Gemini / pi / Agy 会话中。
                        </div>
                    </div>
                </div>

                <div className="org-banner">
                    主索引（<code>index</code>）会在每个会话首轮按 token 预算自动注入；其他子文档（如 <code>coding-style</code>、<code>infra</code>）会作为目录提示提供，Agent 按需调用 <code>context_read</code> 读取，无需在每台机器上同步本地 dotfiles。
                </div>

                <ContextDocsEditor
                    scope="personal"
                    scopeId="me"
                    canEdit={true}
                    heading="我的个人全局上下文"
                    description="优先级：组织上下文 → 个人全局上下文 → 项目/群聊上下文"
                />
            </div>
        </div>
    );
}
