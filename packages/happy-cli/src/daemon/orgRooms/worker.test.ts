import { describe, expect, it, vi } from 'vitest';
import type { OrgDaemonDispatchPayload } from '@slopus/happy-wire';
import { createOrgRoomWorker, extractAssistantTextFromRecord, formatOrgRoomDispatchPrompt } from './worker';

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
            environmentVariables: expect.objectContaining({ VH_ORG_ROOM_ID: 'room-1', VH_ORG_AGENT_ID: 'ag-1', VH_ORG_AGENT_HANDLE: 'infra-bot' }),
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
            { localId: 'org-room-dispatch-disp-1', permissionMode: 'plan' },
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
            machineId: 'm-1',
            token: 'tok',
            spawn: vi.fn(async () => ({ type: 'success' as const, sessionId: 'unused' })),
            live: (id) => id === 'sess-live',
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

    it('reuses a warm live boundSessionId without spawning a new session', async () => {
        const fakeHttp: any = {
            get: vi.fn(async () => ({ data: { dispatches: [sampleDispatch({ boundSessionId: 'sess-warm' })] } })),
            post: vi.fn(async () => ({ data: { ok: true } })),
        };
        const spawn = vi.fn(async () => ({ type: 'success' as const, sessionId: 'should-not-spawn' }));
        const sendPrompt = vi.fn(async () => {});

        const worker = createOrgRoomWorker({
            machineId: 'm-1',
            token: 'tok',
            spawn,
            live: (id) => id === 'sess-warm',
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

    it('B-1038: resets watchdog on turn_started heartbeats and settles reply on turn_ended', async () => {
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

        await new Promise((r) => setTimeout(r, 25));
        // Heartbeats keep the dispatch alive past the idle timeout without false timeout error
        worker.onTurnEvent('sess-hb', 'turn_started');
        await new Promise((r) => setTimeout(r, 45));
        worker.onTurnEvent('sess-hb', 'turn_started');
        await new Promise((r) => setTimeout(r, 45));
        expect(calls.some((c) => c.url.endsWith('/complete'))).toBe(false);

        // Turn finishes; reply flushes on second settle attempt
        worker.onTurnEvent('sess-hb', 'turn_ended');
        setTimeout(() => { replyReady = true; }, 8);
        await new Promise((r) => setTimeout(r, 50));

        const completeCall = calls.find((c) => c.url === '/v1/orgs/dispatches/disp-1/complete');
        expect(completeCall).toEqual({
            url: '/v1/orgs/dispatches/disp-1/complete',
            body: { replyBody: 'llmhub is healthy.', linkedSessionId: 'sess-hb' },
        });
        worker.stop();
    });

    it('B-1041: blocks delegated dispatch outside allowedDirectories and redacts outbound secrets on handoffs', async () => {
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
                                directory: '/srv/allowed/app',
                                allowedDirectories: ['/srv/allowed'],
                                allowedTools: ['context_list'],
                                worktreePolicy: 'auto',
                                effectiveTier: 'readonly',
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

        await new Promise((r) => setTimeout(r, 40));
        expect(calls.find((c) => c.url === '/v1/orgs/dispatches/disp-blocked-dir/complete')?.body?.error).toContain('allowedDirectories');
        expect(spawn).toHaveBeenCalledTimes(1);
        expect(spawn).toHaveBeenCalledWith(expect.objectContaining({
            directory: '/srv/allowed/app',
            environmentVariables: expect.objectContaining({
                VH_ORG_DELEGATED: '1',
                VH_ORG_ALLOWED_TOOLS: 'context_list',
                VH_ORG_ORIGIN_ACTOR: 'bob',
            }),
        }));

        worker.onTurnEvent('sess-ho-1', 'turn_ended');
        await new Promise((r) => setTimeout(r, 40));
        const hoComplete = calls.find((c) => c.url === '/v1/orgs/handoffs/ho-1/complete' && c.body?.status === 'completed');
        expect(hoComplete?.body?.resultSummary).toContain('[REDACTED_SECRET]');
        expect(hoComplete?.body?.resultSummary).not.toContain(fakeSecret);
        worker.stop();
    });
});
