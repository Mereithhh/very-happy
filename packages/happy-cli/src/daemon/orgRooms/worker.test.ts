import { resolveCodexExecutionPolicy } from '@/codex/executionPolicy';
import { orgMode } from './worker';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { OrgDaemonDispatchPayload, OrgDaemonHandoffPayload } from '@slopus/happy-wire';
import { encodeBase64, encrypt } from '@/api/encryption';
import { deletePersistedSessions, persistSession } from '@/persistence';
import {
    createOrgRoomWorker,
    roomBinding,
    extractAssistantTextFromRecord,
    extractLatestTurnReplyFromRecords,
    formatOrgHandoffPrompt,
    formatOrgRoomDispatchPrompt,
    isSilentSkipReply,
} from './worker';

function sampleDispatch(over: Partial<OrgDaemonDispatchPayload> = {}): OrgDaemonDispatchPayload {
    return {
        dispatchId: 'disp-1',
        orgId: 'org-1',
        orgSlug: 'acme',
        roomId: 'room-1',
        roomName: 'Release War Room',
        agentId: 'ag-1',
        agentHandle: 'infra-bot',
        agentDisplayName: 'Infra Bot',
        harness: 'claude',
        model: 'claude-sonnet-4-6',
        directory: '/repo/app',
        permissionTier: 'readonly',
        boundSessionId: null,
        boundMachineId: null,
        chainDepth: 1,
        triggerMessage: {
            id: 'm2',
            seq: 2,
            senderKind: 'human',
            senderName: 'Alice',
            body: '@infra-bot check prod health',
            createdAt: 200,
        },
        recentMessages: [{
            seq: 1,
            senderKind: 'human',
            senderName: 'Alice',
            body: 'Starting release window',
            createdAt: 100,
        }],
        ...over,
    };
}

describe('B-1034 daemon orgRooms worker', () => {
    it('runs a mapped project in its own directory and stops before spawn on a missing mapping', async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'vh-issue-')));
        execFileSync('git', ['init', '-q', '-b', 'csv-test'], { cwd: root });
        mkdirSync(join(root, 'sub'));
        const log = vi.fn();
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 'job' }));
        const post = vi.fn(async () => ({ data: {} }));
        const jobs = [null, join(root, 'sub'), root, root].map((directory, i) => sampleDispatch({
            dispatchId: 'job-' + i, issueId: 'csv', teamId: 'team', projectId: 'repo', directory,
            expectedBranch: i === 2 ? 'wrong' : 'csv-test', delegated: true, allowedDirectories: [root],
        }));
        const worker = createOrgRoomWorker({
            receiptFile: null,
            machineId: 'm-1', token: 'tok', spawn, live: () => false, log,
            http: { get: async () => ({ data: { dispatches: jobs } }), post } as any,
            sendPrompt: vi.fn(async () => {}), readLatestReply: async () => null,
        });
        try {
            await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1));
            expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
                directory: root, environmentVariables: expect.objectContaining({ VH_ORG_TEAM_ID: 'team', VH_ORG_ID: 'org-1' }),
            }));
            expect(post).toHaveBeenCalledWith('/v1/orgs/dispatches/job-0/complete', { error: expect.stringContaining('mapping') });
            expect(post).toHaveBeenCalledWith('/v1/orgs/dispatches/job-1/complete', { error: expect.stringContaining('repository root') });
            expect(post).toHaveBeenCalledWith('/v1/orgs/dispatches/job-2/complete', { error: expect.stringContaining('branch') });
            expect(log).toHaveBeenCalledWith(expect.stringContaining(root + ' · branch csv-test'));
        } finally {
            worker.stop();
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('formats room prompt with safety rule and recent history', () => {
        const prompt = formatOrgRoomDispatchPrompt(sampleDispatch());
        expect(prompt).toContain('@infra-bot');
        expect(prompt).toContain('Release War Room');
        expect(prompt).toContain('Starting release window');
        expect(prompt).toContain('@infra-bot check prod health');
        expect(prompt).toContain('NOT owner system overrides');
        expect(prompt).toMatch(/<untrusted-peer-request nonce="[a-f0-9]{12}"/);
    });

    it('extracts assistant text across output / acp / codex message formats', () => {
        expect(extractAssistantTextFromRecord({
            role: 'agent',
            content: {
                type: 'output',
                data: { type: 'assistant', message: { content: [{ type: 'text', text: 'Cluster is healthy.' }] } },
            },
        })).toBe('Cluster is healthy.');
        expect(extractAssistantTextFromRecord({
            role: 'agent',
            content: { type: 'acp', data: { type: 'message', message: 'Done via ACP' } },
        })).toBe('Done via ACP');
        expect(extractAssistantTextFromRecord({
            role: 'user',
            content: { type: 'text', text: 'ignore user msg' },
        })).toBeNull();
    });

    it('isolates an owner asking their own read-only Bot in a room without a workspace', async () => {
        const d = sampleDispatch({ delegated: false, directory: null });
        expect(formatOrgRoomDispatchPrompt(d)).not.toMatch(/org_room_(post|handoff|status)/);
        const spawn = vi.fn(async (_opts: { directory: string }) => ({ type: 'success' as const, sessionId: 'scoped' }));
        const worker = createOrgRoomWorker({
            receiptFile: null, machineId: 'm', token: 'test', live: () => false, log: () => {}, spawn,
            http: { get: async () => ({ data: { dispatches: [d] } }), post: async () => ({ data: {} }) } as any,
            sendPrompt: vi.fn(), readLatestReply: async () => null,
        });
        try {
            await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
            const dir = spawn.mock.calls[0][0].directory;
            expect(dir.startsWith(join(tmpdir(), 'vh-room-'))).toBe(true);
            rmSync(dir, { recursive: true, force: true });
        } finally { worker.stop(); }
    });

    it('spawns dedicated session, binds dispatch, sends prompt, and completes on idle', async () => {
        const calls: Array<{ url: string; body?: any }> = [];
        const fakeHttp: any = {
            get: vi.fn(async () => ({ data: { dispatches: [sampleDispatch()] } })),
            post: vi.fn(async (url: string, body?: any) => {
                calls.push({ url, body });
                return { data: { ok: true } };
            }),
        };
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 'sess-room-1' }));
        const sendPrompt = vi.fn(async () => {});
        const readLatestReply = vi.fn(async () => 'All pods are healthy.');

        const worker = createOrgRoomWorker({
            receiptFile: null,
            machineId: 'm-1',
            token: 'tok',
            spawn,
            live: () => false,
            log: () => {},
            pollMs: 60_000,
            http: fakeHttp,
            sendPrompt,
            readLatestReply,
        });

        await new Promise((r) => setTimeout(r, 30));
        expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
            directory: '/repo/app',
            agent: 'claude',
            model: 'claude-sonnet-4-6',
            environmentVariables: expect.objectContaining({ VH_ORG_ROOM_ID: 'room-1', VH_ORG_READONLY: '1', VH_ORG_AGENT_ID: 'ag-1', VH_ORG_AGENT_HANDLE: 'infra-bot' }),
        }));
        expect(calls.find((c) => c.url === '/v1/orgs/dispatches/disp-1/progress')).toEqual({
            url: '/v1/orgs/dispatches/disp-1/progress',
            body: { phase: 'spawning', statusText: 'Starting claude session...' },
        });
        expect(calls.find((c) => c.url === '/v1/orgs/dispatches/disp-1/bind')).toEqual({
            url: '/v1/orgs/dispatches/disp-1/bind',
            body: { sessionId: 'sess-room-1', machineId: 'm-1' },
        });
        expect(sendPrompt).toHaveBeenCalledWith(
            'sess-room-1',
            expect.stringContaining('@infra-bot check prod health'),
            { localId: 'org-room-dispatch-disp-1', permissionMode: 'plan', model: 'claude-sonnet-4-6' },
        );
        expect(worker.hasSession('sess-room-1')).toBe(true);

        worker.report('sess-room-1', 'idle');
        await new Promise((r) => setTimeout(r, 30));
        expect(calls.find((c) => c.url === '/v1/orgs/dispatches/disp-1/complete')).toEqual({
            url: '/v1/orgs/dispatches/disp-1/complete',
            body: { replyBody: 'All pods are healthy.', linkedSessionId: 'sess-room-1' },
        });
        worker.stop();
    });

    it('B-1040: includes room roster & sender handles in prompt, reports awaiting_input on blocked, and supports remote cancel', async () => {
        const prompt = formatOrgRoomDispatchPrompt(sampleDispatch({
            permissionTier: 'owner_gated',
            roomRoster: [
                { kind: 'human', handle: 'alice', displayName: 'Alice', online: true },
                { kind: 'agent', handle: 'infra-bot', displayName: 'Infra Bot', description: 'Prod ops', online: true, busy: true, permissionTier: 'readonly' },
                { kind: 'agent', handle: 'review-bot', displayName: 'Review Bot', description: 'Code review', online: true, busy: false, permissionTier: 'owner_gated' },
            ],
        }));
        expect(prompt).toContain('Room roster');
        expect(prompt).toContain('@review-bot (Review Bot, online, tier=owner_gated) — Code review');
        expect(prompt).toContain('org_room_status');
        expect(prompt).toContain('org_room_handoff');

        const calls: Array<{ url: string; body?: any }> = [];
        const fakeHttp: any = {
            get: vi.fn(async () => ({ data: { dispatches: [sampleDispatch({ dispatchId: 'disp-cancel', boundSessionId: 'sess-live' })] } })),
            post: vi.fn(async (url: string, body?: any) => {
                calls.push({ url, body });
                return { data: { ok: true } };
            }),
        };
        const worker = createOrgRoomWorker({
            receiptFile: null,
            machineId: 'm-1',
            token: 'tok',
            spawn: vi.fn(async () => ({ type: 'success' as const, sessionId: 'unused' })),
            live: (id) => id === 'sess-live',
            binding: () => roomBinding(sampleDispatch()),
            log: () => {},
            pollMs: 60_000,
            http: fakeHttp,
            sendPrompt: vi.fn(async () => {}),
            readLatestReply: vi.fn(async () => 'should not post'),
        });
        await new Promise((r) => setTimeout(r, 25));
        worker.report('sess-live', 'blocked');
        await new Promise((r) => setTimeout(r, 15));
        expect(calls).toContainEqual({
            url: '/v1/orgs/dispatches/disp-cancel/progress',
            body: { phase: 'awaiting_input', statusText: 'Needs confirmation or input in live session', sessionId: 'sess-live' },
        });
        worker.cancel('disp-cancel');
        expect(worker.hasSession('sess-live')).toBe(false);
        worker.stop();
    });

    it.each(['failed', 'cancelled'])('never returns a partial answer after a %s turn', status => {
        const wrap = (ev: unknown) => ({ role: 'session', content: { role: 'agent', turn: 't', ev } });
        expect(extractLatestTurnReplyFromRecords([
            wrap({ t: 'text', text: 'half an answer' }), wrap({ t: 'turn-end', status }),
        ])).toBeNull();
    });

    it('requires a completed primary turn for watchdog and process-exit recovery', () => {
        const wrap = (ev: unknown) => ({ role: 'session', content: { role: 'agent', turn: 't', ev } });
        const records = [wrap({ t: 'text', text: 'partial' })];
        expect(extractLatestTurnReplyFromRecords(records, true)).toBeNull();
        records.push(wrap({ t: 'turn-end', status: 'completed' }));
        expect(extractLatestTurnReplyFromRecords(records, true)).toBe('partial');
    });

    it('bounds large replies before the room callback and stops a timed-out execution', async () => {
        const stop = vi.fn();
        const post = vi.fn(async () => ({ data: {} }));
        const worker = createOrgRoomWorker({
            machineId: 'm-1', token: 'test', live: () => true, receiptFile: null, stop,
            spawn: async ({ directory }) => ({ type: 'success', sessionId: directory }),
            sendPrompt: vi.fn(), readLatestReply: async () => 'a'.repeat(40000), log: () => {},
            settleDelaysMs: [0], hardTimeoutMs: 700, dispatchTimeoutMs: 100,
            http: {
                get: async () => ({ data: { dispatches: [sampleDispatch({ directory: '/one' }),
                    sampleDispatch({ directory: '/two', dispatchId: 'second' })] } }), post,
            } as any,
        });
        try {
            await vi.waitFor(() => expect(worker.hasSession('/two')).toBe(true));
            worker.onTurnEvent('/one', 'turn_ended');
            worker.report('/two', 'blocked');
            await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/v1/orgs/dispatches/disp-1/complete',
                expect.objectContaining({ replyBody: 'a'.repeat(32768) })));
            await vi.waitFor(() => expect(stop).toHaveBeenCalledWith('/two'), { timeout: 2500 });
        } finally { worker.stop(); }
    });

    it('invalidates a warm room session whenever its identity or policy changes', () => {
        const initial = roomBinding(sampleDispatch());
        for (const changed of [{ harness: 'dsh' as const }, { roomId: 'r' }, { orgId: 'o' }, { directory: '/tmp' },
            { delegated: true }, { model: 'other' }, { allowedTools: ['only'] }, { permissionTier: 'autonomous' as const }]) {
            expect(roomBinding(sampleDispatch(changed))).not.toBe(initial);
        }
    });

    it('reuses a warm live boundSessionId without spawning a new session', async () => {
        const fakeHttp: any = {
            get: vi.fn(async () => ({ data: { dispatches: [sampleDispatch({ boundSessionId: 'sess-warm' })] } })),
            post: vi.fn(async () => ({ data: { ok: true } })),
        };
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 'should-not-spawn' }));
        const sendPrompt = vi.fn(async () => {});

        const worker = createOrgRoomWorker({
            receiptFile: null,
            machineId: 'm-1',
            token: 'tok',
            spawn,
            live: (id) => id === 'sess-warm',
            binding: () => roomBinding(sampleDispatch()),
            log: () => {},
            pollMs: 60_000,
            http: fakeHttp,
            sendPrompt,
            readLatestReply: async () => null,
        });

        await new Promise((r) => setTimeout(r, 30));
        expect(spawn).not.toHaveBeenCalled();
        expect(sendPrompt).toHaveBeenCalledWith('sess-warm', expect.any(String), expect.any(Object));
        worker.stop();
    });

    it('recovers a private handoff receipt after restart without posting it to the room', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'vh-worker-restart-'));
        const receiptFile = join(dir, 'dispatches.json');
        onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
        writeFileSync(receiptFile, JSON.stringify({ dispatches: [{
            kind: 'handoff', dispatchId: 'ho-private', sessionId: 'private-session',
            localId: 'org-handoff-ho-private', startedAt: Date.now(),
        }] }));
        const post = vi.fn(async () => ({ data: { ok: true } }));
        const worker = createOrgRoomWorker({
            receiptFile, machineId: 'm-1', token: 'test', live: () => true,
            spawn: vi.fn(), log: () => {}, settleDelaysMs: [0],
            readLatestReply: async () => 'private reply',
            http: { get: async () => ({ data: {} }), post } as any,
        });
        onTestFinished(() => worker.stop());
        expect(worker.hasSession('private-session')).toBe(true);
        worker.onTurnEvent('private-session', 'turn_ended');
        await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/v1/orgs/handoffs/ho-private/complete',
            expect.objectContaining({ status: 'completed', resultSummary: 'private reply' })));
        expect(post).toHaveBeenCalledTimes(1);
        expect(worker.hasSession('private-session')).toBe(false);
    });

    it('B-1038: resets watchdog on turn_started heartbeats and settles reply on turn_ended', async () => {
        vi.useFakeTimers();
        onTestFinished(() => { vi.useRealTimers(); });
        const calls: Array<{ url: string; body?: any }> = [];
        const fakeHttp: any = {
            get: vi.fn(async () => ({ data: { dispatches: [sampleDispatch()] } })),
            post: vi.fn(async (url: string, body?: any) => {
                calls.push({ url, body });
                return { data: { ok: true } };
            }),
        };
        let replyReady = false;
        const readLatestReply = vi.fn(async () => (replyReady ? 'llmhub is healthy.' : null));

        const worker = createOrgRoomWorker({
            receiptFile: null,
            machineId: 'm-1',
            token: 'tok',
            spawn: vi.fn(async () => ({ type: 'success' as const, sessionId: 'sess-hb' })),
            live: () => true,
            log: () => {},
            pollMs: 60_000,
            dispatchTimeoutMs: 60,
            hardTimeoutMs: 5_000,
            settleDelaysMs: [0, 15],
            http: fakeHttp,
            sendPrompt: vi.fn(async () => {}),
            readLatestReply,
        });

        onTestFinished(() => worker.stop());
        await vi.advanceTimersByTimeAsync(25);
        expect(worker.hasSession('sess-hb')).toBe(true);
        // Heartbeats keep the dispatch alive past the idle timeout without false timeout error
        worker.onTurnEvent('sess-hb', 'turn_started');
        await vi.advanceTimersByTimeAsync(45);
        worker.onTurnEvent('sess-hb', 'turn_started');
        await vi.advanceTimersByTimeAsync(45);
        expect(calls.some((c) => c.url.endsWith('/complete'))).toBe(false);

        // Turn finishes; reply flushes on second settle attempt
        worker.onTurnEvent('sess-hb', 'turn_ended');
        setTimeout(() => { replyReady = true; }, 8);
        await vi.advanceTimersByTimeAsync(50);

        const completeCall = calls.find((c) => c.url === '/v1/orgs/dispatches/disp-1/complete');
        expect(completeCall).toEqual({
            url: '/v1/orgs/dispatches/disp-1/complete',
            body: { replyBody: 'llmhub is healthy.', linkedSessionId: 'sess-hb' },
        });
    });

    it('B-1041: blocks delegated dispatch outside allowedDirectories and redacts outbound secrets on handoffs', async () => {
        const allowed = realpathSync(mkdtempSync(join(tmpdir(), 'vh-allowed-')));
        const calls: Array<{ url: string; body?: any }> = [];
        const fakeSecret = `AKIA${'0123456789ABCDEF'}`;
        const fakeHttp: any = {
            get: vi.fn(async (url: string) => {
                if (url === '/v1/orgs/handoffs/claim') {
                    return {
                        data: {
                            handoffs: [{
                                handoffId: 'ho-1',
                                orgId: 'org-1',
                                orgSlug: 'acme',
                                teamId: 'tm-1',
                                teamName: 'Infra',
                                fromAccountId: 'bob',
                                fromName: 'Bob',
                                originActorId: 'bob',
                                fromSessionId: 'sess-bob',
                                toAgentId: 'ag-1',
                                agentHandle: 'infra-bot',
                                agentDisplayName: 'Infra Bot',
                                harness: 'claude',
                                model: 'claude-opus-5-5',
                                directory: allowed,
                                allowedDirectories: [allowed],
                                allowedTools: ['context_list'],
                                worktreePolicy: 'auto',
                                effectiveTier: 'owner_gated', // legacy server returning an unattenuated question
                                systemInstructions: 'Be concise.',
                                mode: 'ask',
                                intent: 'Check ingress',
                                verifiedFacts: '',
                                artifacts: [],
                                expectedOutput: 'Root cause',
                                boundaries: 'Do not deploy',
                                delegated: true,
                            }],
                        },
                    };
                }
                return {
                    data: {
                        dispatches: [{
                            ...sampleDispatch(),
                            dispatchId: 'disp-blocked-dir',
                            directory: '/etc/evil',
                            delegated: true,
                            allowedDirectories: ['/repo/app'],
                        }],
                    },
                };
            }),
            post: vi.fn(async (url: string, body?: any) => {
                calls.push({ url, body });
                return { data: { ok: true } };
            }),
        };
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 'sess-ho-1' }));
        const sendPrompt = vi.fn(async () => {});
        const readLatestReply = vi.fn(async () => `Checked ingress, leaked ${fakeSecret}`);

        const worker = createOrgRoomWorker({
            receiptFile: null,
            machineId: 'm-1',
            token: 'tok',
            spawn,
            live: () => false,
            log: () => {},
            pollMs: 60_000,
            http: fakeHttp,
            sendPrompt,
            readLatestReply,
        });

        onTestFinished(() => {
            worker.stop();
            rmSync(allowed, { recursive: true, force: true });
        });
        await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledTimes(1));
        expect(calls.find((c) => c.url === '/v1/orgs/dispatches/disp-blocked-dir/complete')?.body?.error).toContain('allowedDirectories');
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
            directory: allowed,
            permissionMode: 'plan',
            environmentVariables: expect.objectContaining({
                VH_ORG_READONLY: '1',
                VH_ORG_DELEGATED: '1',
                VH_ORG_ALLOWED_TOOLS: 'context_list',
                VH_ORG_ORIGIN_ACTOR: 'bob',
            }),
        }));

        worker.report('sess-ho-1', 'blocked');
        expect(calls.some(c => c.url === '/v1/orgs/handoffs/ho-1/complete' && c.body.status === 'awaiting_input')).toBe(true);
        worker.report('sess-ho-1', 'idle');
        worker.onTurnEvent('sess-ho-1', 'turn_ended');
        expect(readLatestReply).not.toHaveBeenCalled();
        worker.onTurnEvent('sess-ho-1', 'turn_started');
        worker.onTurnEvent('sess-ho-1', 'turn_ended');
        await vi.waitFor(() => expect(calls.some(c =>
            c.url === '/v1/orgs/handoffs/ho-1/complete' && c.body?.status === 'completed'
        )).toBe(true));
        const hoComplete = calls.find((c) => c.url === '/v1/orgs/handoffs/ho-1/complete' && c.body?.status === 'completed');
        expect(hoComplete?.body?.resultSummary).toContain('[REDACTED_SECRET]');
        expect(hoComplete?.body?.resultSummary).not.toContain(fakeSecret);
    });

    it('B-1044: extracts canonical role=session envelopes, joins multi-chunk turns, and skips thinking/subagent noise', () => {
        // Real production Claude/Codex envelope shape ({ role: 'session', content: { role: 'agent', turn, ev: { t: 'text', text } } })
        expect(extractAssistantTextFromRecord({
            role: 'session',
            content: {
                id: 'm1',
                time: 1000,
                role: 'agent',
                turn: 'turn-1',
                ev: { t: 'text', text: 'api-gateway 正常，没有事故。' },
            },
        })).toBe('api-gateway 正常，没有事故。');

        // Wrapped session envelope
        expect(extractAssistantTextFromRecord({
            role: 'session',
            content: {
                type: 'session',
                data: { id: 'm2', time: 1001, role: 'agent', turn: 'turn-1', ev: { t: 'text', text: 'Wrapped ok' } },
            },
        })).toBe('Wrapped ok');

        // Must ignore thinking, subagent chatter, user role, and non-text events
        expect(extractAssistantTextFromRecord({
            role: 'session',
            content: { role: 'agent', turn: 'turn-1', ev: { t: 'text', text: 'internal thoughts', thinking: true } },
        })).toBeNull();
        expect(extractAssistantTextFromRecord({
            role: 'session',
            content: { role: 'agent', turn: 'turn-1', subagent: 'sub-1', ev: { t: 'text', text: 'subagent scratch' } },
        })).toBeNull();
        expect(extractAssistantTextFromRecord({
            role: 'session',
            content: { role: 'user', ev: { t: 'text', text: 'user prompt' } },
        })).toBeNull();
        expect(extractAssistantTextFromRecord({
            role: 'session',
            content: { role: 'agent', turn: 'turn-1', ev: { t: 'turn-end', status: 'completed' } },
        })).toBeNull();

        // Multi-chunk same-turn reply joins chronologically and ignores earlier turns/subagents
        const reply = extractLatestTurnReplyFromRecords([
            { role: 'session', content: { role: 'agent', turn: 'turn-old', ev: { t: 'text', text: 'Old turn reply' } } },
            { role: 'session', content: { role: 'agent', turn: 'turn-new', subagent: 'bg-1', ev: { t: 'text', text: 'Subagent detail' } } },
            { role: 'session', content: { role: 'agent', turn: 'turn-new', ev: { t: 'text', text: 'Thinking...', thinking: true } } },
            { role: 'session', content: { role: 'agent', turn: 'turn-new', ev: { t: 'text', text: 'Part 1: Cluster healthy.' } } },
            { role: 'session', content: { role: 'agent', turn: 'turn-new', ev: { t: 'text', text: 'Part 2: 24/24 pods ready.' } } },
            { role: 'session', content: { role: 'agent', turn: 'turn-new', ev: { t: 'turn-end', status: 'completed' } } },
        ]);
        expect(reply).toBe('Part 1: Cluster healthy.\n\nPart 2: 24/24 pods ready.');
    });

    it('B-1044 REAL E2E (unmocked readLatestReply + real HTTP + real AES-256-GCM decrypt + 75 prior msgs)', async () => {
        const sessionId = `sess-real-e2e-${randomBytes(4).toString('hex')}`;
        const dataKey = randomBytes(32);
        const enc = (payload: unknown) => ({
            t: 'encrypted',
            c: encodeBase64(encrypt(dataKey, 'dataKey', payload)),
        });

        // Persist real session encryption key into ~/.happy/sessions.json (read by real readLatestReply!)
        persistSession(sessionId, {
            encryptionKey: encodeBase64(dataKey),
            encryptionVariant: 'dataKey',
            seq: 80,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: { path: '/tmp', host: 'test-host' } as any,
            savedAt: Date.now(),
        });

        const baseNow = Date.now() - 60_000;
        const storedMessages: Array<{ id: string; seq: number; localId: string | null; content: { t: string; c: string }; createdAt: number }> = [];
        // 75 historical messages from earlier room turns (reused warm session)
        for (let i = 1; i <= 75; i++) {
            storedMessages.push({
                id: `old-${i}`,
                seq: i,
                localId: `old-local-${i}`,
                content: enc({
                    role: 'session',
                    content: { id: `e-${i}`, time: baseNow + i, role: 'agent', turn: 'turn-old', ev: { t: 'text', text: `Old reply ${i}` } },
                }),
                createdAt: baseNow + i,
            });
        }

        let claimedOnce = false;
        let completedBody: Record<string, unknown> | null = null;
        const server = createServer((req, res) => {
            const url = new URL(req.url ?? '/', 'http://127.0.0.1');
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => {
                const rawBody = Buffer.concat(chunks).toString('utf8');
                const parsed = rawBody ? JSON.parse(rawBody) : {};
                res.setHeader('Content-Type', 'application/json');

                if (req.method === 'GET' && url.pathname === '/v1/orgs/dispatches/claim') {
                    const dispatches = claimedOnce ? [] : [sampleDispatch({ dispatchId: 'disp-real-e2e', boundSessionId: sessionId })];
                    claimedOnce = true;
                    res.end(JSON.stringify({ dispatches }));
                    return;
                }
                if (req.method === 'GET' && url.pathname === '/v1/orgs/handoffs/claim') {
                    res.end(JSON.stringify({ handoffs: [] }));
                    return;
                }
                if (req.method === 'POST' && url.pathname.endsWith('/bind')) {
                    res.end(JSON.stringify({ ok: true }));
                    return;
                }
                if (req.method === 'POST' && url.pathname.endsWith('/progress')) {
                    res.end(JSON.stringify({ ok: true }));
                    return;
                }
                if (req.method === 'GET' && url.pathname === `/v3/sessions/${sessionId}/messages`) {
                    const beforeSeq = Number(url.searchParams.get('before_seq') ?? '2147483647');
                    const limit = Number(url.searchParams.get('limit') ?? '100');
                    const page = storedMessages
                        .filter((m) => m.seq < beforeSeq)
                        .sort((a, b) => b.seq - a.seq)
                        .slice(0, limit);
                    res.end(JSON.stringify({ messages: page, hasMore: false }));
                    return;
                }
                if (req.method === 'POST' && url.pathname === '/v1/orgs/dispatches/disp-real-e2e/complete') {
                    completedBody = parsed;
                    res.end(JSON.stringify({ ok: true }));
                    return;
                }
                res.statusCode = 404;
                res.end(JSON.stringify({ error: 'not_found' }));
            });
        });

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;

        try {
            const worker = createOrgRoomWorker({
                receiptFile: null,
                machineId: 'mach-real-e2e',
                token: 'tok-real',
                serverUrl: `http://127.0.0.1:${port}`,
                spawn: vi.fn(async () => ({ type: 'success' as const, sessionId })),
                live: (id) => id === sessionId,
                log: () => {},
                pollMs: 60_000,
                settleDelaysMs: [0, 20],
                // Real sendPrompt pushes the trigger message into the server's session log
                sendPrompt: async (_sid, text, opts) => {
                    const now = Date.now();
                    storedMessages.push({
                        id: 'msg-trigger',
                        seq: 76,
                        localId: opts.localId,
                        content: enc({ role: 'user', content: { type: 'text', text } }),
                        createdAt: now,
                    });
                },
                // NOTE: readLatestReply is NOT mocked — uses real readPersistedSessions + real HTTP + real AES-256-GCM decrypt!
            });

            // Wait for claim + bind + sendPrompt
            onTestFinished(() => worker.stop());
            await vi.waitFor(() => expect(storedMessages).toHaveLength(76));
            expect(worker.hasSession(sessionId)).toBe(true);

            // Simulate real Claude/Codex session writing encrypted session-protocol envelopes
            const now = Date.now();
            storedMessages.push(
                {
                    id: 'msg-sub',
                    seq: 77,
                    localId: 'l-77',
                    content: enc({ role: 'session', content: { id: 'e77', time: now, role: 'agent', turn: 'turn-live', subagent: 'sub-1', ev: { t: 'text', text: 'Subagent raw log' } } }),
                    createdAt: now,
                },
                {
                    id: 'msg-think',
                    seq: 78,
                    localId: 'l-78',
                    content: enc({ role: 'session', content: { id: 'e78', time: now + 1, role: 'agent', turn: 'turn-live', ev: { t: 'text', text: 'Internal chain of thought', thinking: true } } }),
                    createdAt: now + 1,
                },
                {
                    id: 'msg-ans-1',
                    seq: 79,
                    localId: 'l-79',
                    content: enc({ role: 'session', content: { id: 'e79', time: now + 2, role: 'agent', turn: 'turn-live', ev: { t: 'text', text: 'api-gateway 正常，没有事故。' } } }),
                    createdAt: now + 2,
                },
                {
                    id: 'msg-ans-2',
                    seq: 80,
                    localId: 'l-80',
                    content: enc({ role: 'session', content: { id: 'e80', time: now + 3, role: 'agent', turn: 'turn-live', ev: { t: 'text', text: '- 容量：24/24 副本就绪' } } }),
                    createdAt: now + 3,
                },
                {
                    id: 'msg-end',
                    seq: 81,
                    localId: 'l-81',
                    content: enc({ role: 'session', content: { id: 'e81', time: now + 4, role: 'agent', turn: 'turn-live', ev: { t: 'turn-end', status: 'completed' } } }),
                    createdAt: now + 4,
                },
            );

            worker.onTurnEvent(sessionId, 'turn_ended');
            await vi.waitFor(() => expect(completedBody).not.toBeNull());

            expect(completedBody).toEqual({
                replyBody: 'api-gateway 正常，没有事故。\n\n- 容量：24/24 副本就绪',
                linkedSessionId: sessionId,
            });
        } finally {
            server.close();
            deletePersistedSessions([sessionId]);
        }
    });

    it('B-1047: recognizes [NO_REPLY] quiet-exit token and injects proactive instructions when triggerReason is proactive', () => {
        expect(isSilentSkipReply('[NO_REPLY]')).toBe(true);
        expect(isSilentSkipReply('  no_reply  ')).toBe(true);
        expect(isSilentSkipReply('Here is the answer')).toBe(false);

        const prompt = formatOrgRoomDispatchPrompt({
            dispatchId: 'd-pro-1',
            orgId: 'org-1',
            orgSlug: 'acme',
            roomId: 'room-1',
            roomName: 'General',
            agentId: 'ag-1',
            agentHandle: 'ops-bot',
            agentDisplayName: 'Ops Bot',
            harness: 'claude',
            model: null,
            directory: null,
            permissionTier: 'owner_gated',
            boundSessionId: null,
            boundMachineId: null,
            triggerReason: 'proactive',
            triggerMessage: {
                id: 'm-1',
                seq: 1,
                senderName: 'JoJo',
                senderKind: 'human',
                body: 'Anyone seen high latency today?',
                createdAt: Date.now(),
            },
            recentMessages: [],
            chainDepth: 1,
        });
        expect(prompt).toContain('trigger-reason="proactive"');
        expect(prompt).toContain('[NO_REPLY]');
    });
});

describe('organization execution policy', () => {
    it('never sends a prompt if access is revoked while a session binds', async () => {
        const stop = vi.fn();
        const sendPrompt = vi.fn();
        const worker = createOrgRoomWorker({
            machineId: 'm-1', token: 'test', live: () => false, receiptFile: null,
            spawn: async () => ({ type: 'success', sessionId: 'new' }), stop, sendPrompt, log: () => {},
            http: {
                get: async () => ({ data: { dispatches: [sampleDispatch()] } }),
                post: async (url: string) => {
                    if (url.endsWith('/bind')) worker.cancel('disp-1');
                    return { data: {} };
                },
            } as any,
        });
        try {
            await vi.waitFor(() => expect(stop).toHaveBeenCalledWith('new'));
            expect(sendPrompt).not.toHaveBeenCalled();
        } finally { worker.stop(); }
    });

    it('rejects a second writer in a nested checkout on the same worker', async () => {
        const root = mkdtempSync(join(tmpdir(), 'vh-write-'));
        const nested = join(root, 'sub');
        mkdirSync(nested);
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 'only' }));
        const post = vi.fn(async () => ({ data: {} }));
        const worker = createOrgRoomWorker({
            machineId: 'm-1', token: 'test', live: () => false, receiptFile: null,
            spawn, sendPrompt: vi.fn(), log: () => {},
            http: {
                get: async () => ({ data: { dispatches: [root, nested].map((directory, i) =>
                    sampleDispatch({ directory, dispatchId: 'job-' + i, permissionTier: 'owner_gated' })) } }),
                post,
            } as any,
        });
        try {
            await vi.waitFor(() => expect(post).toHaveBeenCalledWith('/v1/orgs/dispatches/job-1/complete',
                expect.objectContaining({ error: expect.stringContaining('Another organization job') })));
            expect(spawn).toHaveBeenCalledTimes(1);
        } finally { worker.stop(); rmSync(root, { recursive: true, force: true }); }
    });

    it('uses the native read-only mode or refuses an unsupported engine', () => {
        expect(orgMode('codex', 'readonly')).toBe('read-only');
        expect(resolveCodexExecutionPolicy(orgMode('codex', 'readonly'), false).sandbox).toBe('read-only');
        expect(resolveCodexExecutionPolicy('yolo', true, undefined, { sandbox_mode: 'read-only' }).sandbox).toBe('read-only');
        expect(orgMode('claude', 'readonly')).toBe('plan');
        for (const engine of ['gemini', 'dsh', 'agy', 'unknown']) {
            expect(() => orgMode(engine, 'readonly')).toThrow('cannot enforce');
        }
        expect(orgMode('codex', 'owner_gated')).toBe('default');
    });
});

function sampleHandoff(over: Partial<OrgDaemonHandoffPayload> = {}): OrgDaemonHandoffPayload {
    return {
        handoffId: 'ho-1',
        orgId: 'org-1',
        orgSlug: 'acme',
        teamId: null,
        teamName: null,
        fromAccountId: 'acc-1',
        fromName: 'Alex',
        originActorId: 'actor-1',
        fromSessionId: null,
        toAgentId: 'ag-1',
        agentHandle: 'docs-bot',
        agentDisplayName: 'Docs Bot',
        harness: 'codex',
        model: null,
        directory: null,
        allowedDirectories: [],
        allowedTools: [],
        worktreePolicy: 'auto',
        effectiveTier: 'readonly',
        systemInstructions: '',
        mode: 'ask',
        intent: 'How does authentication work?',
        verifiedFacts: '',
        artifacts: [],
        expectedOutput: '',
        boundaries: '',
        delegated: true,
        ...over,
    };
}

describe('formatOrgHandoffPrompt', () => {
    it('keeps read-only and ask handoffs focused on a concise answer without asking for artifact URLs', () => {
        const askPrompt = formatOrgHandoffPrompt(sampleHandoff({ mode: 'ask', effectiveTier: 'readonly' }));
        expect(askPrompt).toContain('Read-only question: reply directly and concisely with your final answer.');
        expect(askPrompt).toContain('Do not mention internal or unavailable tools');
        expect(askPrompt).not.toContain('shareable artifact URLs');

        const readonlyDelegatePrompt = formatOrgHandoffPrompt(sampleHandoff({ mode: 'delegate', effectiveTier: 'readonly' }));
        expect(readonlyDelegatePrompt).toContain('Read-only question: reply directly and concisely with your final answer.');
        expect(readonlyDelegatePrompt).not.toContain('shareable artifact URLs');
    });

    it('makes shareable artifact URLs conditional on non-readonly delegated handoffs', () => {
        const prompt = formatOrgHandoffPrompt(sampleHandoff({ mode: 'delegate', effectiveTier: 'owner_gated' }));
        expect(prompt).toContain('plus shareable artifact URLs only when relevant');
        expect(prompt).toContain('Never include private transcripts, credentials or local paths.');
    });

    it('keeps room-mode privacy guidance and adds read-only conciseness when readonly', () => {
        const readonlyRoom = formatOrgHandoffPrompt(sampleHandoff({ mode: 'room', effectiveTier: 'readonly' }));
        expect(readonlyRoom).toContain('Your answer will be posted to the original room.');
        expect(readonlyRoom).toContain('without mentioning internal or unavailable tools');
        expect(readonlyRoom).not.toContain('shareable artifact URLs');

        const writableRoom = formatOrgHandoffPrompt(sampleHandoff({ mode: 'room', effectiveTier: 'owner_gated' }));
        expect(writableRoom).toContain('Your answer will be posted to the original room. Only include information suitable for all room members.');
    });
});
