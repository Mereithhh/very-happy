import { Modal } from '@/modal';
import { supportsAgentRoles } from '@/utils/agentAvailability';
import { useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { GitFork } from 'lucide-react';
import { isMirrorSession } from '@/assistant/assistantSession';
import { isSharedWithMe } from '@/app/sessionAccess';
import { useTranslation } from '@/i18n/useTranslation';
import { useMachine, useSession } from '@/sync/storage';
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
    const navigate = useNavigate();
    const session = useSession(sessionId);
    const machine = useMachine(session?.metadata?.machineId ?? '');
    const busy = useRef(false);
    if (!session || isSharedWithMe(session) || isMirrorSession(session)) return null;
    const flavor = session.metadata?.flavor;
    const acp = flavor === 'agy' || flavor === 'dsh';
    if (!acp && !isForkableFlavor(flavor)) return null;
    if (acp && (session.metadata?.variant === 'assistant' || session.metadata?.teamOperationId || session.metadata?.issue?.id)) return null;
    const zh = lang.startsWith('zh');
    const state = sessionForkBlock(session, { machineOnline: machine?.active === true });
    return ({ running, draft } = {}) => {
        if (acp && !machine?.active) { toast.show(forkReasonText(t, 'offline'), 'error'); return; }
        if (acp && !supportsAgentRoles(machine?.metadata)) {
            toast.show(zh ? '请先升级这台机器的 Very Happy CLI。' : 'Update Very Happy CLI on this machine first.', 'error');
            return;
        }
        if (!acp && typeof state === 'string') { toast.show(forkReasonText(t, state), 'error', { sticky: true }); return; }
        if (busy.current) return;
        busy.current = true;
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
                navigate(`/session/${encodeURIComponent(fork.id)}`);
                if (fork.partial) {
                    toast.show(t(fork.prefilled ? 'session.forkRunningNoticePrefilled' : 'session.forkRunningNotice'), 'info', { sticky: true });
                }
            })
            .catch((error) => {
                const failure = error instanceof ForkFailure ? error : new ForkFailure('failed', String(error));
                toast.show(forkReasonText(t, failure.kind, failure.message), 'error', { sticky: true });
            })
            .finally(() => { busy.current = false; });
    };
}

/**
 * B-851: the header ⋯ 「分叉会话」 item. B-860: while a turn runs it forks
 * the completed turns, prefills the running message and says so in the new
 * session.
 */
export function useSessionForkItem(sessionId: string, running: boolean): MenuItemDef | null {
    const { t, lang } = useTranslation();
    const start = useStartSessionFork(sessionId);
    const contextOnly = useSession(sessionId)?.metadata?.flavor === 'dsh';
    if (!start) return null;
    return {
        key: 'fork',
        label: contextOnly ? (lang.startsWith('zh') ? '带上文新建对话' : 'New chat with context') : t('session.forkAction'),
        icon: GitFork,
        onSelect: () => start({ running }),
    };
}
