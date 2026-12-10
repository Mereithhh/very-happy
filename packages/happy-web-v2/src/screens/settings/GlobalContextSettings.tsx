import { BackButton } from '@/app/BackButton';
import { useTranslation } from '@/i18n/useTranslation';
import { ContextDocsEditor } from '@/screens/orgs/ContextDocsEditor';
import { orgCopy } from '@/screens/orgs/orgCopy';
import '@/screens/orgs/orgs.css';

export function GlobalContextSettings() {
    const { lang } = useTranslation();
    const c = orgCopy(lang);
    return (
        <div className="org-page">
            <div className="org-page-inner">
                <div className="org-header-left">
                    <BackButton />
                    <div>
                        <h1 className="org-title">{c.globalCtxHeader}</h1>
                        <div className="org-subtitle">{c.globalCtxNavSub}</div>
                    </div>
                </div>

                <div className="org-banner">{c.globalCtxBanner}</div>

                <ContextDocsEditor
                    scope="personal"
                    scopeId="me"
                    canEdit={true}
                    heading={c.zh ? '我的个人全局上下文' : 'Personal Global Context'}
                    description={c.zh
                        ? '优先级：组织上下文 → 个人全局上下文 → 项目/群聊上下文'
                        : 'Layer order: Org Context → Personal Global Context → Project / Room Context'}
                />
            </div>
        </div>
    );
}
