import { configuration } from '@/configuration';
import { loadGeminiWrapperAccount } from '@/agentProfiles/geminiAccount';
import { readPersistedSessions } from '@/persistence';
import { extractVisibleAssistantText, readSessionEnvelope } from '@/sessionProtocol/reader';
import { readSessionLog, readSessionMetadata } from '@/sessions/sessionOps';
import { userPromptText, type LogEntry } from '@/sessions/turnState';
import { promptsThrough, MISSING_POINT, type AgyCut } from './agyForkPoint';
import { forkAgyBefore, forkAgySession } from './agyFork';

export type ContextLine = { role: 'user' | 'assistant'; text: string };

// Return only completed top-level turns. Do not feed tools, reasoning,
// cancelled prompts or an unfinished answer into an unrelated conversation.
export function completedContext(log: LogEntry[]): ContextLine[] {
    const lines: ContextLine[] = [];
    let user: string | null = null;
    let answer = '';
    let turn: string | undefined;
    for (const { body } of [...log].sort((a, b) => a.seq - b.seq)) {
        const prompt = userPromptText(body);
        if (prompt) { user = prompt; answer = ''; turn = undefined; continue; }
        const env = readSessionEnvelope(body);
        if (!user || !env || env.subagent) continue;
        if (env.ev.t === 'turn-start') { turn = env.turn; answer = ''; }
        if (turn && env.turn && turn !== env.turn) continue;
        if (env.ev.t === 'turn-end') {
            if (env.ev.status === 'completed' && answer.trim()) {
                lines.push({ role: 'user', text: user.slice(0, 1500) }, { role: 'assistant', text: answer.trim().slice(-1500) });
            }
            user = null;
            answer = '';
        } else if (env.ev.t === 'text') {
            const text = extractVisibleAssistantText(body);
            if (text) answer = (answer + text).slice(-1500);
        }
    }
    return lines.slice(-12);
}

export async function prepareAcpBranch(id: string, engine: 'agy' | 'dsh', directory: string, cut?: AgyCut) {
    const persisted = readPersistedSessions()[id];
    if (!persisted?.metadata || persisted.orgEnv || persisted.metadata.path !== directory || persisted.metadata.flavor !== engine) {
        throw new Error('Branch source does not match this machine, directory or agent');
    }
    const meta = await readSessionMetadata(id, persisted);
    if (!meta || meta.path !== directory || meta.flavor !== engine || meta.variant === 'assistant'
        || meta.teamOperationId || meta.issue?.id || meta.machineId !== persisted.metadata.machineId) {
        throw new Error('Cannot branch this session');
    }
    if (engine === 'dsh') {
        const recent = completedContext(await readSessionLog(id, persisted, 500));
        if (!recent.length) throw new Error('No completed turns in the recent history');
        return { engine, recent, agentProfileId: meta.agentProfile?.id ?? null } as const;
    }
    if (!meta.agySessionId) throw new Error('No Antigravity session to fork');
    const account = loadGeminiWrapperAccount(configuration.happyHomeDir, id, undefined, 'agy');
    if (account.unavailable || (meta.agentProfile?.id ?? null) !== (account.profile?.id ?? null)) {
        throw new Error('Cannot fork Antigravity without the original account');
    }
    const env = { ...process.env, ...account.childEnv };
    if (cut) {
        if (cut.nativeId !== meta.agySessionId || !Number.isSafeInteger(cut.seq) || cut.seq < 1 || cut.seq >= 2147483647) {
            throw new Error(MISSING_POINT);
        }
        // A cancellation tombstone can arrive after a queued prompt was stored.
        const [log, following] = await Promise.all([
            readSessionLog(id, persisted, 500, cut.seq + 1),
            readSessionLog(id, persisted, 500, { after: cut.seq }),
        ]);
        const prompts = promptsThrough(log, cut, !!meta.parentSessionId, following);
        const copy = await forkAgyBefore(meta.agySessionId, directory, prompts, { env });
        return { engine, newAgySessionId: undefined, ...copy, beforeSeq: cut.seq, agentProfileId: meta.agentProfile?.id ?? null } as const;
    }
    const { newAgySessionId } = await forkAgySession(meta.agySessionId, directory, { env });
    return { engine, newAgySessionId, agentProfileId: meta.agentProfile?.id ?? null } as const;
}
