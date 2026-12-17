import { SettingsPage as Page, SettingsHeader as Header } from './SettingsLayout';
import { useTranslation } from '@/i18n/useTranslation';
import { ContextDocsEditor } from '@/screens/orgs/ContextDocsEditor';
import { orgCopy } from '@/screens/orgs/orgCopy';
import '@/screens/orgs/orgs.css';

export function GlobalContextSettings() {
    const { t, lang } = useTranslation();
    const c = orgCopy(lang);
    return (
        <Page>
            <Header
                title={t('settings.globalContext')}
                subtitle={t('settings.globalContextSubtitle')}
            />
            <div className="org-banner">{c.globalCtxBanner}</div>
            <ContextDocsEditor
                scope="personal"
                scopeId="me"
                canEdit={true}
                heading={c.zh ? '我的个人全局上下文' : 'Personal Global Context'}
                description={c.zh
                    ? '直接编辑主索引。子文档可供支持的工具按需读取。这里不会修改本地技能或配置文件。'
                    : 'Edit the index here. Compatible tools can read sub-documents on demand. Local skills and configuration files stay unchanged.'}
            />
        </Page>
    );
}
