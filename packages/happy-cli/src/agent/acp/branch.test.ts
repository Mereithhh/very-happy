import { describe, expect, it } from 'vitest';
import { completedContext } from './branch';
import { isManagedEngine } from '@/assistant/sessionRuntime';
import { resolveCodexExecutionPolicy } from '@/codex/executionPolicy';
import { resolveAgyStartupEffort, resolveAgyStartupModel, shouldSteerAgyTurn } from './agyRunner';

describe('cross-engine behavior', () => {
    it('limits context to six completed user/assistant exchanges, excluding subagents, thoughts and failures', () => {
        const entries = Array.from({ length: 11 }, (_, i) => {
            const item = (ev: unknown, subagent?: string) => ({ role: 'session', content: { role: 'agent', turn: String(i), ev, subagent } });
            return [
                { role: 'user', content: { type: 'text', text: `u${i}` } },
                item({ t: 'turn-start' }),
                item({ t: 'text', text: 'private', thinking: true }),
                item({ t: 'text', text: 'child' }, 'sub'),
                item({ t: 'text', text: `a${i}` }),
                ...(i === 10 ? [] : [item({ t: 'turn-end', status: i === 9 ? 'failed' : i === 8 ? 'cancelled' : 'completed' })]),
            ];
        }).flat().map((body, seq) => ({ body, seq }));
        expect(completedContext(entries.reverse()).map(line => line.text)).toEqual(
            Array.from({ length: 6 }, (_, i) => [`u${i + 2}`, `a${i + 2}`]).flat());
    });
    it.each(['agy', 'dsh'])('only interrupts a %s user turn, never a peer message', agentName => {
        const state = { agentName, delivery: 'steer', fromPeer: false, thinking: true };
        expect(shouldSteerAgyTurn(state)).toBe(true);
        expect(shouldSteerAgyTurn({ ...state, fromPeer: true })).toBe(false);
        expect(shouldSteerAgyTurn({ ...state, thinking: false })).toBe(false);
    });
    it('honors explicit native defaults and loaded sessions', () => {
        expect(resolveAgyStartupModel({ requestedModel: 'default', availableModelCodes: ['gemini-4-neon'] })).toBeNull();
        expect(resolveAgyStartupEffort({ currentEffort: null, availableThoughtCodes: ['high'] })).toBeNull();
    });
    it.each(['agy', 'dsh', 'codex'])('does not inherit %s privileges through the old assistant flag or an issue context', engine => {
        const env = { HAPPY_SESSION_VARIANT: 'assistant', HAPPY_MAIN_AGENT_ENGINE: engine };
        expect(isManagedEngine(engine, env)).toBe(true);
        expect(isManagedEngine(engine, { HAPPY_SESSION_VARIANT: 'assistant' })).toBe(false);
        expect(isManagedEngine(engine, { ...env, VH_ISSUE_ID: 'i' })).toBe(false);
        expect(isManagedEngine(engine, { ...env, VH_TEAM_SCOPE_FILE: '/team' })).toBe(false);
        expect(isManagedEngine(engine, { ...env, VH_ORG_AGENT_ID: 'a' })).toBe(false);
        expect(isManagedEngine(engine, { ...env, HAPPY_FORKED_FROM_SESSION_ID: 'p' })).toBe(false);
    });
    it('does not let session permissions override main-agent approvals', () => {
        expect(resolveCodexExecutionPolicy('yolo', true, { fileEdits: false })).toEqual({ approvalPolicy: 'untrusted', sandbox: 'read-only' });
    });
});
