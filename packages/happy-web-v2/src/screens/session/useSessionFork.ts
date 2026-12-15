import { Modal } from '@/modal';
import { supportsAgentRoles } from '@/utils/agentAvailability';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import { GitFork } from 'lucide-react';
import { isMirrorSession } from '@/assistant/assistantSession';
import { getAppRoot } from '@/app/appBack';
import { isSharedWithMe } from '@/app/sessionAccess';
import { useTranslation } from '@/i18n/useTranslation';
import type { Session } from '@/sync/storageTypes';
import { storage, useSession } from '@/sync/storage';
import { toast } from '@/ui/Toast';
import type { MenuItemDef } from '@/ui';
import { branchAcp, ForkFailure, forkWholeSession, sessionRunningNow } from './forkFlow';
import { forkReasonText, isForkableFlavor, sessionForkBlock } from './forkModel';

/**
 * Start a whole-session fork with the B-851/B-860 toasts and navigation, or
 * null where forking is not offered (agents that cannot fork — pi, gemini, …
 * — mirrors, sessions shared with me). A blocked fork (offline machine, no
 * history yet) says why instead of doing nothing. `running` undefined = read
 * the session's liveness at click time. `draft` (B-861 side chat) is what the
 * new composer gets instead of the running turn's prompt.
 */
export function useStartSessionFork(sessionId: string): ((opts?: { running?: boolean; draft?: string }) => void) | null {
    const { t, lang } = useTranslation();
    return forkAction(useSession(sessionId), useNavigate(), t, lang);
}

function canBranch(session: Session | null | undefined): session is Session {
    if (!session || isSharedWithMe(session) || isMirrorSession(session)) return false;
    const meta = session.metadata;
    if (meta?.flavor === 'agy' || meta?.flavor === 'dsh') {
        return meta.variant !== 'assistant' && !meta.teamOperationId && !meta.issue?.id;
    }
    return isForkableFlavor(meta?.flavor);
}

// Read the live session on selection. A sidebar menu can outlive its row,
// and many message menus can target the same session.
const busy = new Set<string>();
type Translate = ReturnType<typeof useTranslation>['t'];
function forkAction(row: Session | null | undefined, navigate: NavigateFunction, t: Translate, lang: string) {
    if (!canBranch(row)) return null;
    const zh = lang.startsWith('zh');
    return ({ running, draft }: { running?: boolean; draft?: string } = {}) => {
        const { sessions, machines } = storage.getState();
        const session = sessions[row.id];
        if (!canBranch(session) || session.metadata?.flavor !== row.metadata?.flavor) {
            toast.show(forkReasonText(t, 'unsupported'), 'error');
            return;
        }
        const machine = machines[session.metadata?.machineId ?? ''];
        const flavor = session.metadata?.flavor;
        const acp = flavor === 'agy' || flavor === 'dsh';
        const state = sessionForkBlock(session, { machineOnline: machine?.active === true });
        if (acp && !machine?.active) { toast.show(forkReasonText(t, 'offline'), 'error'); return; }
        if (acp && !supportsAgentRoles(machine?.metadata)) {
            toast.show(zh ? '请先升级这台机器的 Very Happy CLI。' : 'Update Very Happy CLI on this machine first.', 'error');
            return;
        }
        if (!acp && typeof state === 'string') { toast.show(forkReasonText(t, state), 'error', { sticky: true }); return; }
        if (busy.has(session.id)) return;
        busy.add(session.id);
        void (async () => {
            if (flavor === 'dsh' && !await Modal.confirm(zh
                ? '新会话沿用原目录和账号，共用文件。仅复制最近最多 6 轮已完成对话的文字到草稿，不含附件和工具记录。检查后手动发送。'
                : 'Use the same account and working directory, sharing files? Up to six completed exchanges go into an editable draft without attachments or tool output. Review it before sending.')) return;
            toast.show(t('session.forkStarting'), 'info');
            if (acp) return branchAcp(session, zh, draft);
            if (typeof state !== 'string') return forkWholeSession(session, state.source, running ?? sessionRunningNow(session), draft);
        })()
            .then((fork) => {
                if (!fork) return;
                const root = getAppRoot();
                navigate(`${root === '/' ? '' : root}/session/${encodeURIComponent(fork.id)}`);
                if (fork.partial) {
                    toast.show(t(fork.prefilled ? 'session.forkRunningNoticePrefilled' : 'session.forkRunningNotice'), 'info', { sticky: true });
                }
            })
            .catch((error) => {
                const failure = error instanceof ForkFailure ? error : new ForkFailure('failed', String(error));
                toast.show(forkReasonText(t, failure.kind, failure.message), 'error', { sticky: true });
            })
            .finally(() => { busy.delete(session.id); });
    };
}

/**
 * B-851: the header ⋯ 「分叉会话」 item. B-860: while a turn runs it forks
 * the completed turns, prefills the running message and says so in the new
 * session.
 */
export function useSessionForkItem(sessionId: string, running: boolean): MenuItemDef | null {
    const { t, lang } = useTranslation();
    return sessionForkItem(useSession(sessionId), useNavigate(), t, lang, running);
}

export function sessionForkItem(session: Session | null | undefined, navigate: NavigateFunction, t: Translate, lang: string, running?: boolean): MenuItemDef | null {
    const start = forkAction(session, navigate, t, lang);
    if (!start) return null;
    const contextOnly = session?.metadata?.flavor === 'dsh';
    return {
        key: 'fork',
        label: contextOnly ? (lang.startsWith('zh') ? '带上文新建对话' : 'New chat with context') : t('session.forkAction'),
        icon: GitFork,
        onSelect: () => start({ running }),
    };
}
