import { Summary } from '@/ui/Summary';
import type { Session } from '@/sync/storageTypes';
import { readSessionAgentProfile } from '@/sync/agentProfiles';
/**
 * B-798 P1-9 — 「会话信息」 from the phone header's ⋯: what the identity
 * popover and the relay badge show on a wide header (agent, machine, path,
 * relay), once those fold away below CHAT_HEADER_IDENTITY_MIN.
 */
import * as Dialog from '@radix-ui/react-dialog';
import { DialogContent } from '@/ui/DialogContent';
import { X } from 'lucide-react';
import type { MachineRelayStatus } from '@/sync/apiSocket';
import { getServerUrl } from '@/sync/serverConfig';
import { useTranslation } from '@/i18n/useTranslation';
import { relayRegionLabel } from './relayLabel';
import './sessionOptionsDialog.css';

export function SessionInfoDialog({ session, open, onOpenChange, agent, host, cwd, relay, feedbackOff }: {
    session?: Session;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    agent: string;
    host?: string;
    cwd?: string;
    relay: MachineRelayStatus;
    /** C-143: why answers here have no 👍/👎. */
    feedbackOff?: { label: string; text: string } | null;
}) {
    const { t, lang } = useTranslation();
    const unknown = t('status.unknown');
    return <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal><Dialog.Overlay className="vh-dialog-overlay so-overlay" /><DialogContent className="vh-dialog so-dialog ch-info-dialog" aria-describedby={undefined}>
            <div className="vh-dialog-head">
                <Dialog.Title className="vh-dialog-title">{t('session.infoTitle')}</Dialog.Title>
                <Dialog.Close asChild><button type="button" className="vh-dialog-close" aria-label={t('common.close')}><X size={18} /></button></Dialog.Close>
            </div>
            <dl className="ch-info-list">
                <dt>{t('session.infoAgent')}</dt><dd>{agent}</dd>
                <dt>{t('session.infoHost')}</dt><dd>{host || unknown}</dd>
                <dt>{t('session.infoPath')}</dt><dd className="mono">{cwd || unknown}</dd>
                <dt>{t('session.chat.relayRegion')}</dt><dd>{relayRegionLabel(relay, getServerUrl())} · {t(`relayBadge.${relay.state}`)}</dd>
                {feedbackOff && <><dt>{feedbackOff.label}</dt><dd>{feedbackOff.text}</dd></>}
            </dl>
            {session?.metadata && <RuntimeDetails session={session} zh={lang.startsWith('zh')} />}
        </DialogContent></Dialog.Portal>
    </Dialog.Root>;
}

export function runtimeRows(session: Session, zh: boolean): [string, string][] {
    const meta = session.metadata;
    if (!meta) return [];
    const runtime = meta.agentRuntime;
    const account = readSessionAgentProfile(meta.agentProfile);
    const rows: [string, string][] = [];
    const add = (cn: string, en: string, value: string | null | undefined) => {
        if (value) rows.push([zh ? cn : en, value]);
    };
    const unknown = zh ? '未确认' : 'Unconfirmed';
    add('执行方式', 'Runtime', runtime && [runtime.transport, runtime.version].filter(Boolean).join(' · '));
    add('程序', 'Executable', runtime?.executable === 'bundled' ? (zh ? 'SDK 内置' : 'SDK bundled') : runtime?.executable);
    add('账号', 'Account', account === null ? (zh ? '本机登录' : 'Machine login') : account?.label);
    add('配置档', 'Profile', runtime?.profile);
    add('启动时模型', 'Initial model', runtime?.baselineModel ?? meta.configuredModel);
    const intended = session.modelMode ?? meta.modelIntent ?? meta.stickyModel;
    if (intended !== meta.currentModelCode) add('选择的模型', 'Selected model', intended === 'default'
        ? (zh ? '跟随本机' : 'Machine default') : intended === 'latest' ? (zh ? '跟随最新' : 'Latest') : intended);
    add('回报的模型', 'Reported model', meta.currentModelCode ?? unknown);
    add('思考强度', 'Reasoning', meta.currentThoughtLevelCode ?? unknown);
    add('权限', 'Permissions', meta.permissionMode ?? unknown);
    add('工具桥', 'Tool bridge', runtime?.bridge);
    add('MCP 服务', 'MCP servers', meta.mcpServers?.map(server => `${server.name} (${server.status})`).join(', '));
    const list = (items?: string[]) => items && `${items.length} · ${items.slice(0, 8).join(', ')}${items.length > 8 ? '…' : ''}`;
    add('已发现技能', 'Discovered skills', list(meta.skills));
    add('已发现工具', 'Discovered tools', list(meta.tools));
    add('Very Happy CLI', 'Very Happy CLI', meta.version);
    if (meta.noAutoUpdateOrArchive === true) {
        add('自动更新与归档', 'Auto-update & archive', zh ? '已锁定（永不自动更新、休眠或归档）' : 'Locked (never auto-update, hibernate, or archive)');
    }
    return rows;
}

function RuntimeDetails({ session, zh }: { session: Session; zh: boolean }) {
    return <details className="ch-runtime">
        <Summary>{zh ? '运行信息' : 'Runtime details'}</Summary>
        <dl className="ch-info-list">
            {runtimeRows(session, zh).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        </dl>
    </details>;
}
