import type { Metadata } from '@/api/types';
import { notifyDaemonSessionStarted } from '@/daemon/controlClient';
import { encodeBase64 } from '@/api/encryption';

/** The authenticated session-started callback resolves the daemon's per-PID
 * spawn promise. Managed agents delay it until tools and the native runtime are ready. */
export async function reportMainReady(response: {
    id: string; encryptionKey: Uint8Array; encryptionVariant: 'legacy' | 'dataKey';
    seq: number; metadataVersion: number; agentStateVersion: number;
} | null | undefined, metadata: Metadata, profile: Metadata['agentProfile']) {
    if (!response || metadata.variant !== 'assistant' || metadata.flavor !== process.env.HAPPY_MAIN_AGENT_ENGINE ||
        profile?.status === 'unavailable') throw new Error('Main agent is not ready');
    const result = await notifyDaemonSessionStarted(response.id, { ...metadata, mainAgentEngine: process.env.HAPPY_MAIN_AGENT_ENGINE as Metadata['mainAgentEngine'], agentProfile: profile }, {
        encryptionKey: encodeBase64(response.encryptionKey),
        encryptionVariant: response.encryptionVariant,
        seq: response.seq,
        metadataVersion: response.metadataVersion,
        agentStateVersion: response.agentStateVersion,
    });
    if (result?.error) throw new Error('Main agent registration failed');
}

/** A session with no primer text must still verify its SDK process, without
 * creating a second conversation or submitting an inference request. */
export async function checkClaudeRuntime(env: NodeJS.ProcessEnv, executable?: string) {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const { resolveClaudeExecutable } = await import('@/claude/remoteArgs');
    let close!: () => void;
    const waiting = new Promise<void>(resolve => { close = resolve; });
    async function* noInput(): AsyncGenerator<never> { await waiting; }
    const probe = query({ prompt: noInput(), options: {
        env, cwd: process.cwd(), settingSources: ['user', 'project', 'local'],
        persistSession: false, pathToClaudeCodeExecutable: resolveClaudeExecutable(executable),
    } });
    const timer = setTimeout(() => probe.close(), 12_000);
    try { await probe.initializationResult(); } finally {
        clearTimeout(timer);
        close();
        probe.close();
    }
}
