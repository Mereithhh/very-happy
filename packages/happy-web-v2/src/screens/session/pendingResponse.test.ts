import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import {
    derivePendingResponse,
    findPendingResponseCandidate,
    PENDING_RESPONSE_MAX_AGE_MS,
    PROMPT_WAITING_DELAY_MS,
    RESPONSE_SLOW_THRESHOLD_MS,
} from './pendingResponse';

const user = (id: string, createdAt: number, text: string, extra: Partial<Message> = {}): Message => ({
    kind: 'user-text',
    id,
    localId: `local-${id}`,
    createdAt,
    text,
    ...extra,
} as Message);

const assistant = (id: string, createdAt: number, text: string): Message => ({
    kind: 'agent-text',
    id,
    localId: null,
    createdAt,
    text,
    isThinking: false,
});

const event = (id: string, createdAt: number, message: string): Message => ({
    kind: 'agent-event',
    id,
    createdAt,
    event: { type: 'message', message },
} as Message);

const onlineIdle = {
    sessionOnline: true,
    sessionArchived: false,
    sessionLive: false,
    hasLiveDraft: false,
    hasPendingPermission: false,
};

describe('pendingResponse', () => {
    it('shows /compact immediately at 0ms and escalates to slow with background tasks at 10s', () => {
        const msgs = [assistant('a1', 1000, 'done'), user('u1', 5000, '/compact')];
        const candidate = findPendingResponseCandidate(msgs, onlineIdle);
        expect(candidate).toEqual({ kind: 'compact', messageId: 'u1', startedAt: 5000, unansweredCount: 1 });

        expect(derivePendingResponse(candidate, { now: 5000, backgroundTasks: 1 })).toEqual({
            kind: 'compact',
            messageId: 'u1',
            startedAt: 5000,
            unansweredCount: 1,
            phase: 'waiting',
            elapsedSeconds: 0,
            backgroundTasks: 1,
        });

        expect(derivePendingResponse(candidate, { now: 5000 + RESPONSE_SLOW_THRESHOLD_MS, backgroundTasks: 1 })).toMatchObject({
            kind: 'compact',
            phase: 'slow',
            elapsedSeconds: 10,
            backgroundTasks: 1,
        });
    });

    it('keeps earliest timestamp and compact kind when user pokes after a stalled /compact', () => {
        const msgs = [
            assistant('a1', 1000, 'done'),
            user('u0', 2000, '给我压缩一下上下文', { inputState: 'canceled' } as Partial<Message>),
            user('u1', 5000, '/compact'),
            user('u2', 12_000, '给我压缩一下上下文'),
        ];
        const candidate = findPendingResponseCandidate(msgs, onlineIdle);
        expect(candidate).toEqual({ kind: 'compact', messageId: 'u1', startedAt: 5000, unansweredCount: 2 });
        expect(derivePendingResponse(candidate, { now: 16_000, backgroundTasks: 1 })?.phase).toBe('slow');
    });

    it('delays normal prompts past the flicker grace window and stops after max age', () => {
        const candidate = findPendingResponseCandidate([user('u1', 1000, 'hello')], onlineIdle);
        expect(candidate?.kind).toBe('prompt');
        expect(derivePendingResponse(candidate, { now: 1000 + PROMPT_WAITING_DELAY_MS - 1, backgroundTasks: 0 })).toBeNull();
        expect(derivePendingResponse(candidate, { now: 1000 + PROMPT_WAITING_DELAY_MS, backgroundTasks: 0 })?.phase).toBe('waiting');
        expect(derivePendingResponse(candidate, { now: 1000 + PENDING_RESPONSE_MAX_AGE_MS, backgroundTasks: 0 })).toBeNull();
    });

    it('returns null when live, offline, archived, answered, sending, failed, canceled, or after an event', () => {
        const pending = [user('u1', 5000, '/compact')];
        expect(findPendingResponseCandidate(pending, { ...onlineIdle, sessionLive: true })).toBeNull();
        expect(findPendingResponseCandidate(pending, { ...onlineIdle, sessionOnline: false })).toBeNull();
        expect(findPendingResponseCandidate(pending, { ...onlineIdle, sessionArchived: true })).toBeNull();
        expect(findPendingResponseCandidate(pending, { ...onlineIdle, hasLiveDraft: true })).toBeNull();
        expect(findPendingResponseCandidate(pending, { ...onlineIdle, hasPendingPermission: true })).toBeNull();
        expect(findPendingResponseCandidate([...pending, event('e1', 5100, 'Compaction started')], onlineIdle)).toBeNull();
        expect(findPendingResponseCandidate([user('u1', 5000, '/compact', { sendState: 'sending' } as Partial<Message>)], onlineIdle)).toBeNull();
        expect(findPendingResponseCandidate([user('u1', 5000, '/compact', { sendState: 'failed' } as Partial<Message>)], onlineIdle)).toBeNull();
        expect(findPendingResponseCandidate([user('u1', 5000, '/compact', { inputState: 'canceled' } as Partial<Message>)], onlineIdle)).toBeNull();
    });
});
