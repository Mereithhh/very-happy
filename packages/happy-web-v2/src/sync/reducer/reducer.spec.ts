import { describe, it, expect } from 'vitest';
import { NormalizedMessage } from '../typesRaw';
import { createReducer } from './reducer';
import { reducer } from './reducer';
import { AgentState } from '../storageTypes';
import { compareMessagesNewestFirst } from '../messageOrder';
import type { Message } from '../typesMessage';

describe('reducer', () => {
    it('folds a sub-agent start and stop into one completed row with its title', () => {
        const state = createReducer();
        const start: NormalizedMessage = {
            id: 'sub-start', localId: null, createdAt: 1000, role: 'event', isSidechain: false,
            content: { type: 'subagent', id: 'worker-1', title: 'Review uploads', status: 'running' },
        };
        const stop: NormalizedMessage = {
            id: 'sub-stop', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
            content: { type: 'subagent', id: 'worker-1', status: 'completed' },
        };

        reducer(state, [start]);
        const result = reducer(state, [stop]);
        expect(result.messages).toHaveLength(1);
        expect(result.messages[0]).toMatchObject({
            kind: 'agent-event',
            event: { type: 'subagent', id: 'worker-1', title: 'Review uploads', status: 'completed' },
        });
    });

    it('does not regress a completed sub-agent during newest-first history backfill', () => {
        const state = createReducer();
        const stop: NormalizedMessage = {
            id: 'sub-stop-newest', localId: null, createdAt: 2000, seq: 20, role: 'event', isSidechain: false,
            content: { type: 'subagent', id: 'worker-2', status: 'completed' },
        };
        const start: NormalizedMessage = {
            id: 'sub-start-oldest', localId: null, createdAt: 1000, seq: 10, role: 'event', isSidechain: false,
            content: { type: 'subagent', id: 'worker-2', title: 'Audit history', status: 'running' },
        };

        reducer(state, [stop]);
        const result = reducer(state, [start]);
        expect(result.messages).toHaveLength(1);
        // B-519: status from the newest event, position from the earliest one.
        expect(result.messages[0]).toMatchObject({
            createdAt: 1000,
            seq: 10,
            kind: 'agent-event',
            event: { type: 'subagent', id: 'worker-2', title: 'Audit history', status: 'completed' },
        });
    });

    // it('should process golden cases', () => {
    //     for (let i = 0; i <= 3; i++) {

    //         // Load raw data
    //         const raw = require(`./__testdata__/log_${i}.json`) as any[];
    //         const rawParsed = raw.map((v: any) => RawRecordSchema.parse(v.content));
    //         for (let i = 0; i < rawParsed.length; i++) {
    //             expect(rawParsed[i]).not.toBeNull();
    //         }
    //         expect(rawParsed, `raw_${i}`).toMatchSnapshot();

    //         const normalized = rawParsed.map((v: any, i) => normalizeRawMessage(`${i}`, null, 0, v));
    //         for (let i = 0; i < normalized.length; i++) {
    //             if (rawParsed[i].role === 'agent' && ((rawParsed[i] as any).content.data.type === 'system' || (rawParsed[i] as any).content.data.type === 'result')) {
    //                 continue;
    //             }
    //             expect(normalized[i]).not.toBeNull();
    //         }
    //         expect(normalized, `normalized_${i}`).toMatchSnapshot();

    //         const state = createReducer();
    //         const newMessages = reducer(state, normalized.filter(v => v !== null));
    //         expect(newMessages, `log_${i}`).toMatchSnapshot();
    //     }
    // });

    describe('user message handling', () => {
        it('keeps working-turn input queued until an incremental turn-end arrives', () => {
            const state = createReducer();
            const queued: NormalizedMessage = {
                id: 'queued-1',
                localId: 'local-queued-1',
                createdAt: 2000,
                role: 'user',
                content: { type: 'text', text: 'status?' },
                isSidechain: false,
                meta: { queuedAt: 2000 },
            };

            const first = reducer(state, [queued]);
            expect(first.messages[0]).toMatchObject({
                kind: 'user-text',
                localId: 'local-queued-1',
                inputState: 'queued',
            });

            const ended = reducer(state, [{
                id: 'turn-end-1',
                localId: null,
                createdAt: 2100,
                role: 'event',
                content: { type: 'ready' },
                isSidechain: false,
            }]);
            expect(ended.messages).toHaveLength(1);
            expect(ended.messages[0]).toMatchObject({
                kind: 'user-text',
                localId: 'local-queued-1',
            });
            expect(ended.messages[0]).not.toHaveProperty('inputState');
            expect(ended.messages[0]).toMatchObject({ displayAt: 2100 });
        });

        it('B-521: input stamped queued after the turn had already ended is not held behind its own reply', () => {
            const state = createReducer();
            const agent = (id: string, seq: number, text: string): NormalizedMessage => ({
                id, localId: null, createdAt: seq * 100, seq, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text, uuid: id, parentUUID: null }],
            } as NormalizedMessage);
            const end = (id: string, seq: number): NormalizedMessage => ({
                id, localId: null, createdAt: seq * 100, seq, role: 'event', isSidechain: false, content: { type: 'ready' },
            });
            reducer(state, [agent('a1', 1, 'answer'), end('e1', 2)]);
            // Tapped a suggestion while this client still believed the turn was live.
            const tapped = reducer(state, [{
                id: 'u2', localId: 'local-u2', createdAt: 300, seq: 3, role: 'user', isSidechain: false,
                content: { type: 'text', text: 'next' }, meta: { queuedAt: 250 },
            }]);
            const user = () => tapped.messages.find((m) => m.kind === 'user-text');
            expect(user()).not.toHaveProperty('inputState');
            const replied = reducer(state, [agent('a2', 4, 'reply'), end('e2', 5)]);
            const placed = replied.messages.find((m) => m.kind === 'user-text') ?? user();
            expect(placed).not.toHaveProperty('inputState');
            expect(placed?.displaySeq ?? undefined).toBeUndefined();
        });

        it('B-521: input that landed while the turn was still producing stays queued until that turn ends', () => {
            const state = createReducer();
            const agent = (id: string, seq: number): NormalizedMessage => ({
                id, localId: null, createdAt: seq * 100, seq, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text: id, uuid: id, parentUUID: null }],
            } as NormalizedMessage);
            reducer(state, [{ id: 'e0', localId: null, createdAt: 50, seq: 1, role: 'event', isSidechain: false, content: { type: 'ready' } }, agent('a1', 2)]);
            const r = reducer(state, [{
                id: 'u3', localId: 'local-u3', createdAt: 300, seq: 3, role: 'user', isSidechain: false,
                content: { type: 'text', text: 'also' }, meta: { queuedAt: 290 },
            }]);
            expect(r.messages.find((m) => m.kind === 'user-text')).toMatchObject({ inputState: 'queued' });
        });

        it('B-521: a second input sent while the agent starts on a just-released queued one stays queued', () => {
            const state = createReducer();
            const agent = (id: string, seq: number): NormalizedMessage => ({
                id, localId: null, createdAt: seq * 100, seq, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text: id, uuid: id, parentUUID: null }],
            } as NormalizedMessage);
            const input = (id: string, seq: number): NormalizedMessage => ({
                id, localId: `l-${id}`, createdAt: seq * 100, seq, role: 'user', isSidechain: false,
                content: { type: 'text', text: id }, meta: { queuedAt: seq * 100 - 10 },
            });
            const end = (id: string, seq: number): NormalizedMessage => ({ id, localId: null, createdAt: seq * 100, seq, role: 'event', isSidechain: false, content: { type: 'ready' } });
            reducer(state, [input('u1', 1), agent('a1', 2), input('A', 3), end('e1', 4)]);
            const r = reducer(state, [input('C', 5)]);
            expect(r.messages.find((m) => m.kind === 'user-text' && m.text === 'C')).toMatchObject({ inputState: 'queued' });
        });

        it('B-521: a seq gap before the input leaves it queued until the gap fills', () => {
            const state = createReducer();
            const end = (id: string, seq: number): NormalizedMessage => ({ id, localId: null, createdAt: seq * 100, seq, role: 'event', isSidechain: false, content: { type: 'ready' } });
            reducer(state, [end('e1', 2)]);
            const early = reducer(state, [{ id: 'B', localId: 'l-B', createdAt: 500, seq: 5, role: 'user', isSidechain: false, content: { type: 'text', text: 'B' }, meta: { queuedAt: 490 } }]);
            expect(early.messages.find((m) => m.kind === 'user-text')).toMatchObject({ inputState: 'queued' });
            const filled = reducer(state, [
                { id: 'uX', localId: null, createdAt: 300, seq: 3, role: 'user', isSidechain: false, content: { type: 'text', text: 'other device' } },
                { id: 'a4', localId: null, createdAt: 400, seq: 4, role: 'agent', isSidechain: false, content: [{ type: 'text', text: 'working', uuid: 'a4', parentUUID: null }] } as NormalizedMessage,
            ]);
            const b = filled.messages.find((m) => m.kind === 'user-text' && m.text === 'B');
            expect(b ?? { inputState: 'queued' }).toMatchObject({ inputState: 'queued' });
        });

        it('derives the same consumed state when history includes user input and turn-end together', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'queued-history',
                localId: 'local-history',
                createdAt: 2000,
                role: 'user',
                content: { type: 'text', text: 'status?' },
                isSidechain: false,
                meta: { queuedAt: 2000 },
            }, {
                id: 'turn-end-history',
                localId: null,
                createdAt: 2100,
                role: 'event',
                content: { type: 'ready' },
                isSidechain: false,
            }]);

            expect(result.messages).toHaveLength(1);
            expect(result.messages[0]).not.toHaveProperty('inputState');
        });

        it('places backfilled queued input at the first following turn-end, not the newest one loaded first', () => {
            const state = createReducer();
            reducer(state, [{
                id: 'latest-end', localId: null, createdAt: 5000, seq: 50,
                role: 'event', content: { type: 'ready' }, isSidechain: false,
            }, {
                id: 'first-end', localId: null, createdAt: 3000, seq: 30,
                role: 'event', content: { type: 'ready' }, isSidechain: false,
            }]);

            const result = reducer(state, [{
                id: 'backfilled-queued', localId: 'local-backfill', createdAt: 2000, seq: 20,
                role: 'user', content: { type: 'text', text: 'queued' }, isSidechain: false,
                meta: { queuedAt: 2000 },
            }]);

            expect(result.messages[0]).toMatchObject({
                kind: 'user-text',
                seq: 20,
                displaySeq: 30,
                displayAt: 3000,
            });
        });

        it('keeps an attachment event in the same queue until turn-end', () => {
            const state = createReducer();
            const first = reducer(state, [{
                id: 'queued-file', localId: 'local-file', createdAt: 2000, seq: 20,
                role: 'agent', isSidechain: false, meta: { queuedAt: 2000 },
                content: [{
                    type: 'tool-call', id: 'file-call', name: 'file',
                    input: { name: 'result.png' }, description: 'Attached file',
                    uuid: 'file-uuid', parentUUID: null,
                }],
            }]);
            expect(first.messages[0]).toMatchObject({
                kind: 'tool-call', inputState: 'queued',
                tool: { name: 'file' },
            });

            const ended = reducer(state, [{
                id: 'file-turn-end', localId: null, createdAt: 3000, seq: 30,
                role: 'event', content: { type: 'ready' }, isSidechain: false,
            }]);
            expect(ended.messages[0]).toMatchObject({
                kind: 'tool-call', displaySeq: 30,
                tool: { name: 'file' },
            });
            expect(ended.messages[0]).not.toHaveProperty('inputState');
        });

        it('applies a durable cancellation after the queued input arrives', () => {
            const state = createReducer();
            reducer(state, [{
                id: 'queued-cancel-later', localId: 'local-cancel-later', createdAt: 2000,
                role: 'user', content: { type: 'text', text: 'cancel me' }, isSidechain: false,
                meta: { queuedAt: 2000 },
            }]);

            const result = reducer(state, [{
                id: 'cancel-event-later', localId: 'cancel-local', createdAt: 2100,
                role: 'event', isSidechain: false,
                content: { type: 'queue-cancel', targetLocalKeys: ['local-cancel-later'] },
            }]);
            expect(result.messages).toHaveLength(1);
            expect(result.messages[0]).toMatchObject({
                kind: 'user-text', localId: 'local-cancel-later', inputState: 'canceled',
            });
        });

        it('keeps a cancellation tombstone when newest-first history reveals the target later', () => {
            const state = createReducer();
            expect(reducer(state, [{
                id: 'cancel-event-first', localId: 'cancel-local', createdAt: 2100,
                role: 'event', isSidechain: false,
                content: { type: 'queue-cancel', targetLocalKeys: ['local-cancel-first'] },
            }]).messages).toHaveLength(0);

            const result = reducer(state, [{
                id: 'queued-cancel-first', localId: 'local-cancel-first', createdAt: 2000,
                role: 'user', content: { type: 'text', text: 'cancel me too' }, isSidechain: false,
                meta: { queuedAt: 2000 },
            }]);
            expect(result.messages[0]).toMatchObject({
                kind: 'user-text', localId: 'local-cancel-first', inputState: 'canceled',
            });
        });

        it('carries a B-332 reason from a CLI tombstone so the message stays visible + marked', () => {
            const state = createReducer();
            const result = reducer(state, [
                {
                    id: 'cfg-queued-cancel', localId: 'local-cli-cancel', createdAt: 2000,
                    role: 'user', content: { type: 'text', text: 'never ran' }, isSidechain: false,
                    meta: { queuedAt: 2000 },
                },
                {
                    id: 'cli-cancel-event', localId: 'cli-local', createdAt: 2100,
                    role: 'event', isSidechain: false,
                    content: { type: 'queue-cancel', targetLocalKeys: ['local-cli-cancel'], reason: 'restarted' },
                },
            ]);
            expect(result.messages[0]).toMatchObject({
                kind: 'user-text', localId: 'local-cli-cancel', inputState: 'canceled', cancelReason: 'restarted',
            });
        });

        it('B-854: a CLI tombstone marks a message sent to an idle agent (no queuedAt), in either page order', () => {
            const tombstone: NormalizedMessage = {
                id: 'cli-failed-event', localId: 'cli-failed', createdAt: 2100,
                role: 'event', isSidechain: false,
                content: { type: 'queue-cancel', targetLocalKeys: ['local-idle-failed'], reason: 'failed' },
            };
            const idleSend: NormalizedMessage = {
                id: 'idle-failed', localId: 'local-idle-failed', createdAt: 2000,
                role: 'user', content: { type: 'text', text: 'pre-flight failed' }, isSidechain: false,
            };
            const tombstoneFirst = createReducer();
            reducer(tombstoneFirst, [tombstone]);
            expect(reducer(tombstoneFirst, [idleSend]).messages[0]).toMatchObject({
                kind: 'user-text', localId: 'local-idle-failed', inputState: 'canceled', cancelReason: 'failed',
            });
            const messageFirst = createReducer();
            reducer(messageFirst, [idleSend]);
            const marked = reducer(messageFirst, [tombstone]).messages;
            expect(marked.find((m) => m.kind === 'user-text')).toMatchObject({ inputState: 'canceled', cancelReason: 'failed' });
        });

        it('should process user messages with localId', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg1',
                    localId: 'local123',
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'Hello' },
                    isSidechain: false
                }
            ];

            const result = reducer(state, messages);
            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('user-text');
            if (result.messages[0].kind === 'user-text') {
                expect(result.messages[0].text).toBe('Hello');
            }
            expect(state.localIds.has('local123')).toBe(true);
        });

        it('should deduplicate user messages by localId', () => {
            const state = createReducer();
            
            // First message with localId
            const messages1: NormalizedMessage[] = [
                {
                    id: 'msg1',
                    localId: 'local123',
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'First' },
                    isSidechain: false
                }
            ];
            
            const result1 = reducer(state, messages1);
            expect(result1.messages).toHaveLength(1);

            // Second message with same localId should be ignored
            const messages2: NormalizedMessage[] = [
                {
                    id: 'msg2',
                    localId: 'local123',
                    createdAt: 2000,
                    role: 'user',
                    content: { type: 'text', text: 'Second' },
                    isSidechain: false
                }
            ];
            
            const result2 = reducer(state, messages2);
            expect(result2.messages).toHaveLength(0);
        });

        it('should deduplicate user messages by message id when no localId', () => {
            const state = createReducer();
            
            // First message without localId
            const messages1: NormalizedMessage[] = [
                {
                    id: 'msg1',
                    localId: null,
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'First' },
                    isSidechain: false
                }
            ];
            
            const result1 = reducer(state, messages1);
            expect(result1.messages).toHaveLength(1);

            // Second message with same id should be ignored
            const messages2: NormalizedMessage[] = [
                {
                    id: 'msg1',
                    localId: null,
                    createdAt: 2000,
                    role: 'user',
                    content: { type: 'text', text: 'Second' },
                    isSidechain: false
                }
            ];
            
            const result2 = reducer(state, messages2);
            expect(result2.messages).toHaveLength(0);
        });

        it('should process multiple user messages with different localIds', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg1',
                    localId: 'local123',
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'First' },
                    isSidechain: false
                },
                {
                    id: 'msg2',
                    localId: 'local456',
                    createdAt: 2000,
                    role: 'user',
                    content: { type: 'text', text: 'Second' },
                    isSidechain: false
                },
                {
                    id: 'msg3',
                    localId: null,
                    createdAt: 3000,
                    role: 'user',
                    content: { type: 'text', text: 'Third' },
                    isSidechain: false
                }
            ];

            const result = reducer(state, messages);
            expect(result.messages).toHaveLength(3);
            if (result.messages[0].kind === 'user-text') {
                expect(result.messages[0].text).toBe('First');
            }
            if (result.messages[1].kind === 'user-text') {
                expect(result.messages[1].text).toBe('Second');
            }
            if (result.messages[2].kind === 'user-text') {
                expect(result.messages[2].text).toBe('Third');
            }
        });
    });

    describe('agent text message handling', () => {
        it('should process agent text messages', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'agent1',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'text',
                        text: 'Hello from Claude!',
                        uuid: 'test-uuid-1',
                        parentUUID: null
                    }]
                }
            ];

            const result = reducer(state, messages);
            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('agent-text');
            if (result.messages[0].kind === 'agent-text') {
                expect(result.messages[0].text).toBe('Hello from Claude!');
            }
        });

        it('should process multiple text blocks in one agent message', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'agent1',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    isSidechain: false,
                    content: [
                        {
                            type: 'text',
                            text: 'Part 1',
                            uuid: 'test-uuid-2',
                            parentUUID: null
                        },
                        {
                            type: 'text',
                            text: 'Part 2',
                            uuid: 'test-uuid-2',
                            parentUUID: null
                        }
                    ]
                }
            ];

            const result = reducer(state, messages);
            expect(result.messages).toHaveLength(2);
            if (result.messages[0].kind === 'agent-text') {
                expect(result.messages[0].text).toBe('Part 1');
            }
            if (result.messages[1].kind === 'agent-text') {
                expect(result.messages[1].text).toBe('Part 2');
            }
        });

        it('ignores empty text and thinking blocks from persisted Claude turns', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [{
                id: 'agent-empty',
                localId: null,
                createdAt: 1000,
                role: 'agent',
                isSidechain: false,
                content: [
                    { type: 'text', text: '', uuid: 'empty-text', parentUUID: null },
                    { type: 'thinking', thinking: '  \n', uuid: 'empty-thinking', parentUUID: null },
                ],
            }];

            const result = reducer(state, messages);

            expect(result.messages).toHaveLength(0);
        });
    });

    describe('per-turn result metadata', () => {
        it('attaches per-message usage to agent text', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'agent1',
                localId: null,
                createdAt: 1000,
                role: 'agent',
                isSidechain: false,
                content: [{ type: 'text', text: 'Answer', uuid: 'u1', parentUUID: null }],
                usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 10 }
            } as NormalizedMessage]);

            expect(result.messages).toHaveLength(1);
            const msg = result.messages[0];
            expect(msg.kind).toBe('agent-text');
            if (msg.kind === 'agent-text') {
                expect(msg.usage).toEqual({ inputTokens: 100, outputTokens: 50, cacheRead: 10 });
            }
        });

        it('stamps cost/duration/turns onto the final agent text of the turn via ready event', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'agent1', localId: null, createdAt: 1000, role: 'agent', isSidechain: false,
                    content: [{ type: 'text', text: 'Final answer', uuid: 'u1', parentUUID: null }],
                    usage: { input_tokens: 200, output_tokens: 80 }
                } as NormalizedMessage,
                {
                    id: 'ready1', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
                    content: {
                        type: 'ready',
                        turnMeta: {
                            costUsd: 0.0234,
                            totalDurationMs: 4200,
                            numTurns: 3,
                            usage: { inputTokens: 200, outputTokens: 80, cacheRead: 5 }
                        }
                    }
                } as NormalizedMessage
            ];

            const result = reducer(state, messages);
            const textMsg = result.messages.find(m => m.kind === 'agent-text');
            expect(textMsg).toBeDefined();
            if (textMsg && textMsg.kind === 'agent-text') {
                expect(textMsg.costUsd).toBe(0.0234);
                expect(textMsg.totalDurationMs).toBe(4200);
                expect(textMsg.numTurns).toBe(3);
                expect(textMsg.usage).toEqual({ inputTokens: 200, outputTokens: 80, cacheRead: 5 });
            }
        });

        it('B-980: joins the tagged request ids to the final answer of that turn', () => {
            const state = createReducer();
            const result = reducer(state, [
                { id: 'agent1', localId: null, createdAt: 1000, role: 'agent', isSidechain: false, turn: 'turn-9', content: [{ type: 'text', text: 'Answer', uuid: 'u1', parentUUID: null }] } as NormalizedMessage,
                { id: 'ready1', localId: null, createdAt: 2000, role: 'event', isSidechain: false, content: { type: 'ready', turnMeta: { costUsd: 0.1, turnId: 'turn-9', modelRequestIds: ['r1', 'r2'] } } } as NormalizedMessage,
            ]);
            const textMsg = result.messages.find(m => m.kind === 'agent-text');
            expect(textMsg && textMsg.kind === 'agent-text' && [textMsg.turnId, textMsg.modelRequestIds]).toEqual(['turn-9', ['r1', 'r2']]);
        });

        it('a legacy answer without a turn id does not acquire a neighboring turn’s request ids', () => {
            const result = reducer(createReducer(), [
                { id: 'answer', localId: null, createdAt: 1000, role: 'agent', isSidechain: false,
                    content: [{ type: 'text', text: 'Old answer', uuid: 'answer', parentUUID: null }] },
                { id: 'end', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
                    content: { type: 'ready', turnMeta: { turnId: 'other', modelRequestIds: ['r-other'] } } },
            ]);
            const [answer] = result.messages;
            expect(answer.kind === 'agent-text' && [answer.turnId, answer.modelRequestIds]).toEqual([undefined, undefined]);
        });

        it('B-980: a turn without text never pins its request ids on the previous turn\'s answer', () => {
            const state = createReducer();
            const result = reducer(state, [
                { id: 'agent1', localId: null, createdAt: 1000, role: 'agent', isSidechain: false, turn: 'turn-1', content: [{ type: 'text', text: 'Answer', uuid: 'u1', parentUUID: null }] } as NormalizedMessage,
                { id: 'ready1', localId: null, createdAt: 2000, role: 'event', isSidechain: false, content: { type: 'ready', turnMeta: { turnId: 'turn-1', modelRequestIds: ['r1'] } } } as NormalizedMessage,
                { id: 'ready2', localId: null, createdAt: 3000, role: 'event', isSidechain: false, content: { type: 'ready', turnMeta: { turnId: 'turn-2', modelRequestIds: ['r2'] } } } as NormalizedMessage,
            ]);
            const textMsg = result.messages.find(m => m.kind === 'agent-text');
            expect(textMsg && textMsg.kind === 'agent-text' && [textMsg.turnId, textMsg.modelRequestIds]).toEqual(['turn-1', ['r1']]);
        });

        it('B-980: an answer knows its turn from its own envelope (Codex / ACP turn-ends carry no metadata)', () => {
            const state = createReducer();
            const result = reducer(state, [
                { id: 'agent1', localId: null, createdAt: 1000, role: 'agent', isSidechain: false, turn: 'turn-7', content: [{ type: 'text', text: 'Answer', uuid: 'u1', parentUUID: null }] } as NormalizedMessage,
                { id: 'ready1', localId: null, createdAt: 2000, role: 'event', isSidechain: false, content: { type: 'ready', status: 'completed' } } as NormalizedMessage,
            ]);
            const textMsg = result.messages.find(m => m.kind === 'agent-text');
            expect(textMsg && textMsg.kind === 'agent-text' && textMsg.turnId).toBe('turn-7');
        });

        it('associates ready metadata across reducer calls (streaming)', () => {
            const state = createReducer();
            reducer(state, [{
                id: 'agent1', localId: null, createdAt: 1000, role: 'agent', isSidechain: false,
                content: [{ type: 'text', text: 'Streamed answer', uuid: 'u1', parentUUID: null }]
            } as NormalizedMessage]);

            const result = reducer(state, [{
                id: 'ready1', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
                content: { type: 'ready', turnMeta: { costUsd: 0.5, numTurns: 1 } }
            } as NormalizedMessage]);

            const textMsg = result.messages.find(m => m.kind === 'agent-text');
            expect(textMsg).toBeDefined();
            if (textMsg && textMsg.kind === 'agent-text') {
                expect(textMsg.costUsd).toBe(0.5);
                expect(textMsg.numTurns).toBe(1);
            }
        });

        it('renders a failed ready event as a visible agent event', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'failed1', localId: null, createdAt: 2000, role: 'event', isSidechain: false,
                content: { type: 'ready', status: 'failed', error: 'provider overloaded' },
            } as NormalizedMessage]);
            expect(result.messages).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    kind: 'agent-event',
                    event: { type: 'message', message: 'provider overloaded' },
                }),
            ]));
        });
    });

    describe('mixed message processing', () => {
        it('should handle interleaved user and agent messages', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'user1',
                    localId: 'local1',
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'Question 1' },
                    isSidechain: false
                },
                {
                    id: 'agent1',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    content: [{
                        type: 'text',
                        text: 'Answer 1',
                        uuid: 'test-uuid-3',
                        parentUUID: null
                    }],
                    isSidechain: false
                },
                {
                    id: 'user2',
                    localId: 'local2',
                    createdAt: 3000,
                    role: 'user',
                    content: { type: 'text', text: 'Question 2' },
                    isSidechain: false
                },
                {
                    id: 'agent2',
                    localId: null,
                    createdAt: 4000,
                    role: 'agent',
                    content: [{
                        type: 'text',
                        text: 'Answer 2',
                        uuid: 'test-uuid-4',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];

            const result = reducer(state, messages);
            expect(result.messages).toHaveLength(4);
            expect(result.messages[0].kind).toBe('user-text');
            if (result.messages[0].kind === 'user-text') {
                expect(result.messages[0].text).toBe('Question 1');
            }
            expect(result.messages[1].kind).toBe('agent-text');
            if (result.messages[1].kind === 'agent-text') {
                expect(result.messages[1].text).toBe('Answer 1');
            }
            expect(result.messages[2].kind).toBe('user-text');
            if (result.messages[2].kind === 'user-text') {
                expect(result.messages[2].text).toBe('Question 2');
            }
            expect(result.messages[3].kind).toBe('agent-text');
            if (result.messages[3].kind === 'agent-text') {
                expect(result.messages[3].text).toBe('Answer 2');
            }
        });
    });

    describe('edge cases', () => {
        it('should handle empty message array', () => {
            const state = createReducer();
            const result = reducer(state, []);
            expect(result.messages).toHaveLength(0);
        });

        it('should not duplicate agent messages when applied multiple times', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'agent1',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    content: [{
                        type: 'text',
                        text: 'Hello world!',
                        uuid: 'test-uuid-5',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];

            // Apply the same messages multiple times
            const result1 = reducer(state, messages);
            expect(result1.messages).toHaveLength(1);
            
            const result2 = reducer(state, messages);
            expect(result2.messages).toHaveLength(0); // Should not add duplicates
            
            const result3 = reducer(state, messages);
            expect(result3.messages).toHaveLength(0); // Still no duplicates
        });

        it('should filter out null normalized messages', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'user1',
                    localId: 'local1',
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'Valid' },
                    isSidechain: false
                }
            ];

            const result = reducer(state, messages);
            expect(result.messages).toHaveLength(1);
            if (result.messages[0].kind === 'user-text') {
                expect(result.messages[0].text).toBe('Valid');
            }
        });

        it('should handle summary messages', () => {
            const state = createReducer();
            const messages: NormalizedMessage[] = [
                {
                    id: 'agent1',
                    localId: null,
                    createdAt: 1000,
                    role: 'event',
                    content: {
                        type: 'message',
                        message: 'This is a summary'
                    },
                    isSidechain: false
                }
            ];

            const result = reducer(state, messages);
            // Summary messages should be processed but may not appear in output
            expect(result).toBeDefined();
        });
    });

    describe('AgentState permissions', () => {
        it('should create tool messages for pending permission requests', () => {
            const state = createReducer();
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                }
            };

            const result = reducer(state, [], agentState);
            
            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('tool-call');
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].tool.name).toBe('Bash');
                expect(result.messages[0].tool.state).toBe('running');
                expect(result.messages[0].tool.permission).toEqual({
                    id: 'tool-1',
                    status: 'pending'
                });
            }
        });

        it('should update permission status for completed requests', () => {
            const state = createReducer();
            
            // First create a pending permission
            const agentState1: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState1);
            expect(result1.messages).toHaveLength(1);

            // Then mark it as completed
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'denied',
                        reason: 'User denied permission'
                    }
                }
            };

            const result2 = reducer(state, [], agentState2);
            expect(result2.messages).toHaveLength(1);
            if (result2.messages[0].kind === 'tool-call') {
                expect(result2.messages[0].tool.state).toBe('error');
                expect(result2.messages[0].tool.permission?.status).toBe('denied');
                expect(result2.messages[0].tool.permission?.reason).toBe('User denied permission');
            }
        });

        it('should match incoming tool calls to approved permission messages', () => {
            const state = createReducer();
            
            // First create an approved permission
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState);
            expect(result1.messages).toHaveLength(1);
            
            // Then receive the actual tool call from the agent
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'ls -la' },
                        description: null,
                        uuid: 'msg-1-uuid',
                        parentUUID: null
                    }]
                }
            ];

            const result2 = reducer(state, messages, agentState);
            
            // The tool call should be matched to the existing permission message
            // So we should get an update to the existing message, not a new one
            expect(result2.messages).toHaveLength(1);
            if (result2.messages[0].kind === 'tool-call') {
                expect(result2.messages[0].tool.permission?.status).toBe('approved');
                expect(result2.messages[0].tool.state).toBe('running');
                expect(result2.messages[0].tool.name).toBe('Bash');
            }
        });

        it('should merge real tool-call patch args into matched permission messages', () => {
            const state = createReducer();
            const fileChanges = {
                'src/example.ts': {
                    modify: {
                        old_content: 'before',
                        new_content: 'after'
                    }
                }
            };
            const changes = {
                'src/example.ts': {
                    modify: {
                        old_content: 'before',
                        new_content: 'after'
                    }
                }
            };
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'CodexPatch',
                        arguments: { fileChanges },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };

            reducer(state, [], agentState);

            const messages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'CodexPatch',
                        input: {
                            auto_approved: false,
                            changes
                        },
                        description: 'Apply patch to 1 file',
                        uuid: 'msg-1-uuid',
                        parentUUID: null
                    }]
                }
            ];

            const result = reducer(state, messages, agentState);

            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('tool-call');
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].tool.input).toEqual({
                    auto_approved: false,
                    changes,
                    fileChanges
                });
                expect(result.messages[0].tool.startedAt).toBe(3000);
            }
        });

        it('should match tool calls by ID regardless of arguments', () => {
            const state = createReducer();
            
            // Create multiple pending permission requests
            const agentState1: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    },
                    'tool-2': {
                        tool: 'Bash',
                        arguments: { command: 'pwd' },
                        createdAt: 2000
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState1);
            expect(result1.messages).toHaveLength(2);

            // Approve both permissions
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 3000,
                        status: 'approved'
                    },
                    'tool-2': {
                        tool: 'Bash',
                        arguments: { command: 'pwd' },
                        createdAt: 2000,
                        completedAt: 3000,
                        status: 'approved'
                    }
                }
            };
            
            reducer(state, [], agentState2);

            // Now receive a tool call from the agent
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 4000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'pwd' },
                        description: null,
                        uuid: 'msg-2-uuid',
                        parentUUID: null
                    }]
                }
            ];

            // Pass agentState2 - it's always provided as current state
            const result3 = reducer(state, messages, agentState2);
            
            // Should return the updated permission message (ID match)
            expect(result3.messages).toHaveLength(1);
            expect(result3.messages[0].kind).toBe('tool-call');
            if (result3.messages[0].kind === 'tool-call') {
                // With ID matching, keeps original permission arguments
                expect(result3.messages[0].tool.input).toEqual({ command: 'ls -la' });
            }
            
            // Verify that tool-1 is in the map
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            // Should have both tool IDs in the map
            expect(state.toolIdToMessageId.size).toBe(2);
        });

        it('should not create new message when tool can be matched to existing permission (priority to newest)', () => {
            const state = createReducer();
            
            // Create multiple approved permissions with same tool but different times
            const agentState: AgentState = {
                completedRequests: {
                    'tool-old': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    },
                    'tool-new': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 3000,
                        completedAt: 4000,
                        status: 'approved'
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState);
            expect(result1.messages).toHaveLength(2);
            
            // Store the message IDs
            const oldMessageId = state.toolIdToMessageId.get('tool-old');
            const newMessageId = state.toolIdToMessageId.get('tool-new');
            
            // Now receive a tool call that matches both
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 5000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'ls' },
                        description: null,
                        uuid: 'msg-3-uuid',
                        parentUUID: null
                    }]
                }
            ];

            // Pass agentState - it's always provided as current state
            const result2 = reducer(state, messages, agentState);
            
            // Should only return the updated message that matched
            expect(result2.messages).toHaveLength(1);
            expect(result2.messages[0].kind).toBe('tool-call');
            if (result2.messages[0].kind === 'tool-call') {
                expect(result2.messages[0].tool.input).toEqual({ command: 'ls' });
            }
            
            // With new design, tool-1 creates a new message since it doesn't match tool-old or tool-new
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            expect(state.toolIdToMessageId.has('tool-old')).toBe(true);
            expect(state.toolIdToMessageId.has('tool-new')).toBe(true);
            
            // Verify that old messages were not updated (tool-1 is different ID)
            const newMessage = state.messages.get(newMessageId!);
            expect(newMessage?.tool?.startedAt).toBeNull();
            
            const oldMessage = state.messages.get(oldMessageId!);
            expect(oldMessage?.tool?.startedAt).toBeNull();
        });

        it('should not create duplicate messages when called twice with same AgentState', () => {
            const state = createReducer();
            
            // AgentState with both pending and completed permissions
            const agentState: AgentState = {
                requests: {
                    'tool-pending': {
                        tool: 'Read',
                        arguments: { file: 'test.txt' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-completed': {
                        tool: 'Write',
                        arguments: { file: 'output.txt', content: 'hello' },
                        createdAt: 2000,
                        completedAt: 3000,
                        status: 'approved'
                    }
                }
            };
            
            // First call - should create messages
            const result1 = reducer(state, [], agentState);
            expect(result1.messages).toHaveLength(2);
            
            // Verify the messages were created
            expect(state.toolIdToMessageId.has('tool-pending')).toBe(true);
            expect(state.toolIdToMessageId.has('tool-completed')).toBe(true);
            
            // Second call with same AgentState - should not create duplicates
            const result2 = reducer(state, [], agentState);
            expect(result2.messages).toHaveLength(0); // No new messages
            
            // Verify the mappings still exist and haven't changed
            expect(state.toolIdToMessageId.size).toBe(2);
            
            // Third call with a message and same AgentState - still no duplicates
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 4000,
                    role: 'user',
                    content: { type: 'text', text: 'Hello' },
                    isSidechain: false
                }
            ];
            
            const result3 = reducer(state, messages, agentState);
            expect(result3.messages).toHaveLength(1); // Only the user message
            expect(result3.messages[0].kind).toBe('user-text');
            
            // Verify permission messages weren't duplicated
            expect(state.toolIdToMessageId.size).toBe(2);
        });

        it('should prioritize tool call over permission request when both provided simultaneously', () => {
            const state = createReducer();
            
            // AgentState with approved permission
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            // Tool call message with different timestamp
            const messages: NormalizedMessage[] = [
                {
                    id: 'tool-msg-1',
                    localId: null,
                    createdAt: 5000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'ls' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            // Process both simultaneously
            const result = reducer(state, messages, agentState);
            
            // Should create only one message (the tool call takes priority)
            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('tool-call');
            if (result.messages[0].kind === 'tool-call') {
                // Should use tool call's timestamp, not permission's
                expect(result.messages[0].createdAt).toBe(5000);
                expect(result.messages[0].id).toBeDefined();
                
                // Should have permission info from AgentState (it was skipped in Phase 0 but attached in Phase 2)
                expect(result.messages[0].tool.permission).toBeDefined();
                expect(result.messages[0].tool.permission?.id).toBe('tool-1');
                expect(result.messages[0].tool.permission?.status).toBe('approved');
            }
            
            // Verify only the tool message was created, not a separate permission message
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            // Tool ID maps to message ID
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            expect(toolMsgId).toBeDefined();
        });

        it('should preserve original timestamps when request received first, then tool call', () => {
            const state = createReducer();
            
            // First: Process permission request
            const agentState1: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState1);
            expect(result1.messages).toHaveLength(1);
            
            const permMessageId = state.toolIdToMessageId.get('tool-1');
            const originalMessage = state.messages.get(permMessageId!);
            expect(originalMessage?.createdAt).toBe(1000);
            expect(originalMessage?.realID).toBeNull();
            
            // Then: Approve the permission
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState2);
            expect(result2.messages).toHaveLength(1); // Same message, updated
            
            // Finally: Receive the actual tool call
            const messages: NormalizedMessage[] = [
                {
                    id: 'tool-msg-1',
                    localId: null,
                    createdAt: 5000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'ls' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result3 = reducer(state, messages, agentState2);
            expect(result3.messages).toHaveLength(1); // Same message, updated
            
            // Check the final state of the message
            const finalMessage = state.messages.get(permMessageId!);
            
            // Original timestamp should be preserved
            expect(finalMessage?.createdAt).toBe(1000);
            
            // But realID should be updated to the tool message's ID
            expect(finalMessage?.realID).toBe('tool-msg-1');
            
            // Tool should be updated with execution details
            expect(finalMessage?.tool?.startedAt).toBe(5000);
            expect(finalMessage?.tool?.permission?.status).toBe('approved');
            
            // Verify the tool is properly linked
            expect(state.toolIdToMessageId.get('tool-1')).toBe(permMessageId);
        });

        it('should create separate messages for same tool name with different arguments', () => {
            const state = createReducer();
            
            // AgentState with two approved permissions for same tool but different arguments
            const agentState: AgentState = {
                completedRequests: {
                    'tool-ls': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    },
                    'tool-pwd': {
                        tool: 'Bash',
                        arguments: { command: 'pwd' },
                        createdAt: 1500,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            // Process permissions
            const result1 = reducer(state, [], agentState);
            expect(result1.messages).toHaveLength(2);
            
            // Both should be separate messages
            const lsMessageId = state.toolIdToMessageId.get('tool-ls');
            const pwdMessageId = state.toolIdToMessageId.get('tool-pwd');
            expect(lsMessageId).toBeDefined();
            expect(pwdMessageId).toBeDefined();
            expect(lsMessageId).not.toBe(pwdMessageId);
            
            // Verify the messages have correct arguments
            const lsMessage = state.messages.get(lsMessageId!);
            const pwdMessage = state.messages.get(pwdMessageId!);
            expect(lsMessage?.tool?.input).toEqual({ command: 'ls -la' });
            expect(pwdMessage?.tool?.input).toEqual({ command: 'pwd' });
            
            // Now receive the first tool call (pwd)
            const messages1: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-pwd',
                        name: 'Bash',
                        input: { command: 'pwd' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result2 = reducer(state, messages1, agentState);
            expect(result2.messages).toHaveLength(1);
            
            // Should match to the pwd permission (newer one, matching arguments)
            expect(state.toolIdToMessageId.get('tool-pwd')).toBe(pwdMessageId);
            // ls permission should have its own message
            expect(state.toolIdToMessageId.has('tool-ls')).toBe(true);
            
            // Now receive the second tool call (ls)
            const messages2: NormalizedMessage[] = [
                {
                    id: 'msg-2',
                    localId: null,
                    createdAt: 4000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-ls',
                        name: 'Bash',
                        input: { command: 'ls -la' },
                        description: null,
                        uuid: 'tool-uuid-2',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result3 = reducer(state, messages2, agentState);
            expect(result3.messages).toHaveLength(1);
            
            // Should match to the ls permission
            expect(state.toolIdToMessageId.get('tool-ls')).toBe(lsMessageId);
            
            // Both tools should be in the map
            expect(state.toolIdToMessageId.size).toBe(2);
            
            // Verify final states
            const finalLsMessage = state.messages.get(lsMessageId!);
            const finalPwdMessage = state.messages.get(pwdMessageId!);
            expect(finalLsMessage?.tool?.startedAt).toBe(4000);
            expect(finalPwdMessage?.tool?.startedAt).toBe(3000);
        });

        it('should update permission message when tool call has matching ID', () => {
            const state = createReducer();
            
            // AgentState with a pending permission request
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                }
            };
            
            // Tool call with matching ID (arguments don't matter with ID matching)
            const messages: NormalizedMessage[] = [
                {
                    id: 'tool-msg-1',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'pwd' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            // Process both simultaneously
            const result = reducer(state, messages, agentState);
            
            // Should update the existing permission message
            expect(result.messages).toHaveLength(1);
            
            // Verify the message was updated with tool execution details
            if (result.messages[0].kind === 'tool-call') {
                // Should keep original permission data
                expect(result.messages[0].tool.permission?.id).toBe('tool-1');
                expect(result.messages[0].tool.permission?.status).toBe('pending');
                // Should keep original arguments from permission
                expect(result.messages[0].tool.input).toEqual({ command: 'ls -la' });
                // Should keep original timestamp
                expect(result.messages[0].createdAt).toBe(1000);
            }
            
            // Verify internal state - should be the same message
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            
            // They should be the same message now
            const permMsgId = state.toolIdToMessageId.get('tool-1');
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            expect(permMsgId).toBe(toolMsgId);
            
            // Now approve the permission and send its tool call
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 3000,
                        status: 'approved'
                    }
                }
            };
            
            const messages2: NormalizedMessage[] = [
                {
                    id: 'tool-msg-2',
                    localId: null,
                    createdAt: 4000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',  // Must match permission ID
                        name: 'Bash',
                        input: { command: 'ls -la' },
                        description: null,
                        uuid: 'tool-uuid-2',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result2 = reducer(state, messages2, agentState2);
            
            // Should update the permission message
            expect(result2.messages).toHaveLength(1);
            expect(result2.messages[0].kind).toBe('tool-call');
            if (result2.messages[0].kind === 'tool-call') {
                expect(result2.messages[0].tool.input).toEqual({ command: 'ls -la' });
                expect(result2.messages[0].tool.permission?.status).toBe('approved');
            }
            
            // Verify it matched to the correct permission (same ID now)
            // Should resolve to the permission message since it was created first
            expect(state.toolIdToMessageId.get('tool-1')).toBe(permMsgId);
        });

        it('should handle full permission lifecycle: pending -> approved -> tool execution -> completion', () => {
            const state = createReducer();
            
            // Step 1: Create pending permission
            const agentState1: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Read',
                        arguments: { file: '/test.txt' },
                        createdAt: 1000
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState1);
            expect(result1.messages).toHaveLength(1);
            expect(result1.messages[0].kind).toBe('tool-call');
            if (result1.messages[0].kind === 'tool-call') {
                expect(result1.messages[0].tool.state).toBe('running');
                expect(result1.messages[0].tool.permission?.status).toBe('pending');
            }
            
            // Step 2: Approve permission
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Read',
                        arguments: { file: '/test.txt' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState2);
            expect(result2.messages).toHaveLength(1);
            if (result2.messages[0].kind === 'tool-call') {
                expect(result2.messages[0].tool.permission?.status).toBe('approved');
                expect(result2.messages[0].tool.state).toBe('running');
            }
            
            // Step 3: Tool call arrives
            const toolMessages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Read',
                        input: { file: '/test.txt' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result3 = reducer(state, toolMessages, agentState2);
            expect(result3.messages).toHaveLength(1);
            if (result3.messages[0].kind === 'tool-call') {
                expect(result3.messages[0].tool.startedAt).toBe(3000);
            }
            
            // Step 4: Tool result arrives
            const resultMessages: NormalizedMessage[] = [
                {
                    id: 'msg-2',
                    localId: null,
                    createdAt: 4000,
                    role: 'agent',
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-1',
                        content: 'File contents',
                        is_error: false,
                        uuid: 'result-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result4 = reducer(state, resultMessages, agentState2);
            expect(result4.messages).toHaveLength(1);
            if (result4.messages[0].kind === 'tool-call') {
                expect(result4.messages[0].tool.state).toBe('completed');
                expect(result4.messages[0].tool.result).toBe('File contents');
                expect(result4.messages[0].tool.completedAt).toBe(4000);
            }
        });

        it('should handle denied and canceled permissions correctly', () => {
            const state = createReducer();
            
            // Create two permissions
            const agentState1: AgentState = {
                requests: {
                    'tool-deny': {
                        tool: 'Write',
                        arguments: { file: '/secure.txt', content: 'hack' },
                        createdAt: 1000
                    },
                    'tool-cancel': {
                        tool: 'Delete',
                        arguments: { file: '/important.txt' },
                        createdAt: 1500
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState1);
            expect(result1.messages).toHaveLength(2);
            
            // Deny first, cancel second
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-deny': {
                        tool: 'Write',
                        arguments: { file: '/secure.txt', content: 'hack' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'denied',
                        reason: 'Unauthorized access'
                    },
                    'tool-cancel': {
                        tool: 'Delete',
                        arguments: { file: '/important.txt' },
                        createdAt: 1500,
                        completedAt: 2500,
                        status: 'canceled',
                        reason: 'User canceled'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState2);
            expect(result2.messages).toHaveLength(2);
            
            const deniedMsg = result2.messages.find(m => 
                m.kind === 'tool-call' && m.tool.name === 'Write'
            );
            const canceledMsg = result2.messages.find(m => 
                m.kind === 'tool-call' && m.tool.name === 'Delete'
            );
            
            if (deniedMsg?.kind === 'tool-call') {
                expect(deniedMsg.tool.state).toBe('error');
                expect(deniedMsg.tool.permission?.status).toBe('denied');
                expect(deniedMsg.tool.permission?.reason).toBe('Unauthorized access');
                expect(deniedMsg.tool.result).toEqual({ error: 'Unauthorized access' });
            }
            
            if (canceledMsg?.kind === 'tool-call') {
                expect(canceledMsg.tool.state).toBe('error');
                expect(canceledMsg.tool.permission?.status).toBe('canceled');
                expect(canceledMsg.tool.permission?.reason).toBe('User canceled');
                expect(canceledMsg.tool.result).toEqual({ error: 'User canceled' });
            }
        });

        it('should handle tool result arriving before tool call (race condition)', () => {
            const state = createReducer();
            
            // Tool result arrives first
            const resultMessages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-1',
                        content: 'Success',
                        is_error: false,
                        uuid: 'result-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result1 = reducer(state, resultMessages);
            expect(result1.messages).toHaveLength(0); // Should not create anything visible
            // Orphan result is stashed, not dropped (backward backfill can deliver
            // the result page before its older tool-call page).
            expect(state.pendingToolResults.has('tool-1')).toBe(true);

            // Tool call arrives later
            const toolMessages: NormalizedMessage[] = [
                {
                    id: 'msg-2',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Test',
                        input: { test: true },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];

            const result2 = reducer(state, toolMessages);
            expect(result2.messages).toHaveLength(1);
            if (result2.messages[0].kind === 'tool-call') {
                // Stashed orphan result is applied as soon as the tool-call shows up
                // — otherwise the tool would render "running" forever.
                expect(result2.messages[0].tool.state).toBe('completed');
                expect(result2.messages[0].tool.result).toBe('Success');
                // completedAt comes from the result message's own createdAt
                expect(result2.messages[0].tool.completedAt).toBe(1000);
            }
            expect(state.pendingToolResults.has('tool-1')).toBe(false);

            // Result arrives again (duplicate delivery) — tool is no longer
            // running, so the duplicate must not overwrite anything.
            const resultMessages2: NormalizedMessage[] = [
                {
                    id: 'msg-3',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-1',
                        content: 'Different',
                        is_error: true,
                        uuid: 'result-uuid-2',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];

            const result3 = reducer(state, resultMessages2, null);
            expect(result3.messages).toHaveLength(0);

            const msgId = state.toolIdToMessageId.get('tool-1');
            const message = msgId ? state.messages.get(msgId) : null;
            expect(message?.tool?.state).toBe('completed');
            expect(message?.tool?.result).toBe('Success');
            expect(message?.tool?.completedAt).toBe(1000);
        });

        it('should handle interleaved messages from multiple sources correctly', () => {
            const state = createReducer();
            
            // Mix of user messages, permissions, and tool calls
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'echo "hello"' },
                        createdAt: 1500
                    }
                },
                completedRequests: {
                    'tool-2': {
                        tool: 'Read',
                        arguments: { file: 'test.txt' },
                        createdAt: 500,
                        completedAt: 1000,
                        status: 'approved'
                    }
                }
            };
            
            const messages: NormalizedMessage[] = [
                // User message
                {
                    id: 'user-1',
                    localId: 'local-1',
                    createdAt: 1000,
                    role: 'user',
                    content: { type: 'text', text: 'Do something' },
                    isSidechain: false
                },
                // Agent text
                {
                    id: 'agent-1',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    content: [{
                        type: 'text',
                        text: 'I will help you',
                        uuid: 'agent-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                },
                // Tool call
                {
                    id: 'tool-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-new',
                        name: 'Write',
                        input: { file: 'output.txt', content: 'data' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result = reducer(state, messages, agentState);
            
            // Should create: 1 user, 1 agent text, 1 tool from permission request,
            // 1 tool from completed permission, 1 new tool call
            expect(result.messages).toHaveLength(5);
            
            const types = result.messages.map(m => m.kind).sort();
            expect(types).toEqual(['agent-text', 'tool-call', 'tool-call', 'tool-call', 'user-text']);
            
            // Verify each has correct properties
            const userMsg = result.messages.find(m => m.kind === 'user-text');
            expect(userMsg?.createdAt).toBe(1000);
            
            const pendingPerm = result.messages.find(m => 
                m.kind === 'tool-call' && m.tool.permission?.status === 'pending'
            );
            expect(pendingPerm).toBeDefined();
            
            const approvedPerm = result.messages.find(m => 
                m.kind === 'tool-call' && m.tool.permission?.status === 'approved'
            );
            expect(approvedPerm).toBeDefined();
        });

        it('should not allow multiple tool results for the same tool ID', () => {
            const state = createReducer();
            
            // Create a tool call
            const toolMessages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Test',
                        input: {},
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            reducer(state, toolMessages);
            
            // First result
            const result1Messages: NormalizedMessage[] = [
                {
                    id: 'msg-2',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-1',
                        content: 'First result',
                        is_error: false,
                        uuid: 'result-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result1 = reducer(state, result1Messages);
            expect(result1.messages).toHaveLength(1);
            if (result1.messages[0].kind === 'tool-call') {
                expect(result1.messages[0].tool.state).toBe('completed');
                expect(result1.messages[0].tool.result).toBe('First result');
            }
            
            // Second result (should be ignored)
            const result2Messages: NormalizedMessage[] = [
                {
                    id: 'msg-3',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-1',
                        content: 'Should not override',
                        is_error: true,
                        uuid: 'result-uuid-2',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result2 = reducer(state, result2Messages);
            expect(result2.messages).toHaveLength(0); // No changes
            
            // Verify original result is preserved
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            const toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.state).toBe('completed');
            expect(toolMsg?.tool?.result).toBe('First result');
        });

        it('should handle permission updates after tool execution started', () => {
            const state = createReducer();
            
            // Create approved permission
            const agentState1: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            reducer(state, [], agentState1);
            
            // Tool call arrives and matches
            const toolMessages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'ls' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            reducer(state, toolMessages, agentState1);
            
            // Try to change permission status (should not affect running tool)
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000,
                        completedAt: 4000,
                        status: 'denied',
                        reason: 'Changed mind'
                    }
                }
            };
            
            const result = reducer(state, [], agentState2);
            expect(result.messages).toHaveLength(0); // No changes, tool already started
            
            // Verify tool is still running
            const permMsgId = state.toolIdToMessageId.get('tool-1');
            const permMsg = state.messages.get(permMsgId!);
            expect(permMsg?.tool?.state).toBe('running');
            expect(permMsg?.tool?.permission?.status).toBe('approved'); // Status unchanged
        });

        it('should handle empty or null AgentState gracefully', () => {
            const state = createReducer();
            
            // Test with null
            const result1 = reducer(state, [], null);
            expect(result1.messages).toHaveLength(0);
            
            // Test with undefined
            const result2 = reducer(state, [], undefined);
            expect(result2.messages).toHaveLength(0);
            
            // Test with empty AgentState
            const emptyState: AgentState = {};
            const result3 = reducer(state, [], emptyState);
            expect(result3.messages).toHaveLength(0);
            
            // Test with null requests/completedRequests
            const partialState: AgentState = {
                requests: null,
                completedRequests: null
            };
            const result4 = reducer(state, [], partialState);
            expect(result4.messages).toHaveLength(0);
        });

        it('should match completed permissions and tool calls by ID even with different arguments', () => {
            const state = createReducer();
            
            // AgentState has completed permission for Bash with 'ls' command
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls' },
                        createdAt: 1000,
                        completedAt: 1500,
                        status: 'approved'
                    }
                }
            };
            
            // Incoming messages have tool call for Bash with 'pwd' command
            const messages: NormalizedMessage[] = [
                {
                    id: 'msg-1',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'pwd' },
                        description: null,
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }],
                    isSidechain: false
                }
            ];
            
            const result = reducer(state, messages, agentState);
            
            // Should update the existing permission message (ID match)
            expect(result.messages).toHaveLength(1);
            
            // The message should have the permission's arguments
            const toolMessage = result.messages[0];
            expect(toolMessage.kind).toBe('tool-call');
            if (toolMessage.kind === 'tool-call') {
                expect(toolMessage.tool.name).toBe('Bash');
                // Keeps original permission arguments
                expect(toolMessage.tool.input).toEqual({ command: 'ls' });
                expect(toolMessage.tool.permission?.status).toBe('approved');
            }
        });

        it('should maintain correct state across many operations', () => {
            const state = createReducer();
            let totalMessages = 0;
            
            // Simulate a long conversation with many operations
            for (let i = 0; i < 10; i++) {
                // Add user message
                const userMsg: NormalizedMessage[] = [
                    {
                        id: `user-${i}`,
                        localId: `local-${i}`,
                        createdAt: i * 1000,
                        role: 'user',
                        content: { type: 'text', text: `Message ${i}` },
                        isSidechain: false
                    }
                ];
                
                const userResult = reducer(state, userMsg);
                expect(userResult.messages).toHaveLength(1);
                totalMessages++;
                
                // Add permission
                const agentState: AgentState = {
                    requests: {
                        [`perm-${i}`]: {
                            tool: 'Test',
                            arguments: { index: i },
                            createdAt: i * 1000 + 100
                        }
                    }
                };
                
                const permResult = reducer(state, [], agentState);
                expect(permResult.messages).toHaveLength(1);
                totalMessages++;
                
                // Approve permission
                const approvedState: AgentState = {
                    completedRequests: {
                        [`perm-${i}`]: {
                            tool: 'Test',
                            arguments: { index: i },
                            createdAt: i * 1000 + 100,
                            completedAt: i * 1000 + 200,
                            status: 'approved'
                        }
                    }
                };
                
                reducer(state, [], approvedState);
            }
            
            // Verify state integrity
            expect(state.messages.size).toBe(totalMessages);
            expect(state.toolIdToMessageId.size).toBe(10);
            expect(state.localIds.size).toBe(10);
            
            // Try to add duplicates (should not increase count)
            const duplicateUser: NormalizedMessage[] = [
                {
                    id: 'user-0',
                    localId: 'local-0',
                    createdAt: 0,
                    role: 'user',
                    content: { type: 'text', text: 'Duplicate' },
                    isSidechain: false
                }
            ];
            
            const dupResult = reducer(state, duplicateUser);
            expect(dupResult.messages).toHaveLength(0);
            expect(state.messages.size).toBe(totalMessages); // No increase
        });

        it('should NOT create duplicate messages for pending permission requests', () => {
            const state = createReducer();
            
            // AgentState with a pending permission request
            const agentState: AgentState = {
                requests: {
                    'tool-pending-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                }
            };
            
            // Process the pending permission - should create exactly ONE message
            const result1 = reducer(state, [], agentState);
            expect(result1.messages).toHaveLength(1);
            expect(result1.messages[0].kind).toBe('tool-call');
            
            // Verify only one message exists
            const pendingMessageId = state.toolIdToMessageId.get('tool-pending-1');
            expect(pendingMessageId).toBeDefined();
            expect(state.messages.size).toBe(1);
            
            // Process again with same state - should not create duplicate
            const result2 = reducer(state, [], agentState);
            expect(result2.messages).toHaveLength(0); // No new messages
            expect(state.messages.size).toBe(1); // Still only one message
            
            // Verify the message has correct permission status
            const message = state.messages.get(pendingMessageId!);
            expect(message?.tool?.permission?.status).toBe('pending');
            expect(message?.tool?.permission?.id).toBe('tool-pending-1');
        });

        it('should match permissions when tool messages are loaded BEFORE AgentState', () => {
            const state = createReducer();
            
            // First, process the tool call message (as if loaded from storage)
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1000,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            const messages = [toolMessage];
            const result1 = reducer(state, messages);
            
            // Should create the tool message
            expect(result1.messages).toHaveLength(1);
            expect(state.messages.size).toBe(1);
            
            // Now process the AgentState with pending permission
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 900  // Permission requested before the tool call
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState);
            
            // Should NOT create a new message, but update the existing one
            expect(result2.messages).toHaveLength(1); // The updated message
            expect(state.messages.size).toBe(1); // Still only one message
            
            // The existing tool message should now have the permission attached
            const messageId = state.toolIdToMessageId.get('tool-1');
            expect(messageId).toBeDefined();
            
            const message = state.messages.get(messageId!);
            expect(message?.tool?.name).toBe('Bash');
            expect(message?.tool?.permission?.status).toBe('pending');
            expect(message?.tool?.permission?.id).toBe('tool-1');
        });

        it('should match permissions when tool messages are loaded AFTER AgentState', () => {
            const state = createReducer();
            
            // First, process the AgentState with pending permission
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 900
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState);
            
            // Should create a permission message
            expect(result1.messages).toHaveLength(1);
            expect(state.messages.size).toBe(1);
            
            // Now process the tool call message
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1000,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            const messages = [toolMessage];
            const result2 = reducer(state, messages, agentState);
            
            // Should NOT create a new message, but update the existing permission message
            expect(result2.messages).toHaveLength(1); // The updated message
            expect(state.messages.size).toBe(1); // Still only one message
            
            // The permission message should now be linked to the tool
            const messageId = state.toolIdToMessageId.get('tool-1');
            expect(messageId).toBeDefined();
            
            const message = state.messages.get(messageId!);
            expect(message?.tool?.name).toBe('Bash');
            expect(message?.tool?.permission?.status).toBe('pending');
            expect(message?.tool?.permission?.id).toBe('tool-1');
            expect(message?.tool?.startedAt).toBe(1000); // From the tool message
        });

        it('should not downgrade approved permission to pending when AgentState has both', () => {
            const state = createReducer();
            
            // AgentState with both pending and completed for same permission
            // This can happen when server sends stale data
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash', 
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            // Process tool message
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            const messages = [toolMessage];
            const result = reducer(state, messages, agentState);
            
            // Should create one message
            expect(result.messages).toHaveLength(1);
            
            // Permission should be approved, NOT pending
            const messageId = state.toolIdToMessageId.get('tool-1');
            expect(messageId).toBeDefined();
            const message = state.messages.get(messageId!);
            expect(message).toBeDefined();
            expect(message?.tool).toBeDefined();
            expect(message?.tool?.permission).toBeDefined();
            expect(message?.tool?.permission?.status).toBe('approved'); // Not 'pending'!
        });

        it('should update permission status when AgentState changes from pending to approved', () => {
            const state = createReducer();
            
            // First, create a tool message with pending permission
            const agentState1: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                }
            };
            
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            // Process with pending permission
            const messages = [toolMessage];
            const result1 = reducer(state, messages, agentState1);
            
            // Should create one message with pending permission
            expect(result1.messages).toHaveLength(1);
            expect(state.messages.size).toBe(1);
            
            const messageId = state.toolIdToMessageId.get('tool-1');
            expect(messageId).toBeDefined();
            
            let message = state.messages.get(messageId!);
            expect(message?.tool?.permission?.status).toBe('pending');
            
            // Now update AgentState to approved
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            // Process only the new AgentState (simulating applySessions update)
            const result2 = reducer(state, [], agentState2);
            
            // Should return the updated message
            expect(result2.messages).toHaveLength(1);
            expect(state.messages.size).toBe(1); // Still only one message
            
            // Check that the permission status was updated
            message = state.messages.get(messageId!);
            expect(message?.tool?.permission?.status).toBe('approved');
            expect(message?.tool?.permission?.id).toBe('tool-1');
        });

        it('should handle app loading flow: tool loaded first, then AgentState with approved permission', () => {
            const state = createReducer();
            
            // Step 1: Load tool message first (without AgentState) - simulates messages loaded before sessions
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            const messages = [toolMessage];
            const result1 = reducer(state, messages); // No AgentState
            
            // Tool should be created without permission
            expect(result1.messages).toHaveLength(1);
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            expect(toolMsgId).toBeDefined();
            let toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission).toBeUndefined();
            expect(toolMsg?.tool?.state).toBe('running');
            
            // Step 2: AgentState arrives with both pending and approved (sessions loaded)
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState);
            
            // Should update the existing tool with approved permission
            expect(result2.messages).toHaveLength(1); // Updated message
            expect(state.messages.size).toBe(1); // Still only one message
            
            toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission).toBeDefined();
            expect(toolMsg?.tool?.permission?.status).toBe('approved');
            expect(toolMsg?.tool?.permission?.id).toBe('tool-1');
            expect(toolMsg?.tool?.state).toBe('running'); // Should stay running for approved
        });

        it('should handle app loading flow: tool loaded first, then AgentState with denied permission', () => {
            const state = createReducer();
            
            // Step 1: Load tool message first
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'rm -rf /' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            const messages = [toolMessage];
            reducer(state, messages);
            
            // Step 2: AgentState arrives with denied permission
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'rm -rf /' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'rm -rf /' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'denied',
                        reason: 'Dangerous command'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState);
            
            // Should update the existing tool with denied permission
            expect(result2.messages).toHaveLength(1);
            
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            const toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('denied');
            expect(toolMsg?.tool?.permission?.reason).toBe('Dangerous command');
            expect(toolMsg?.tool?.state).toBe('error'); // Should change to error
            expect(toolMsg?.tool?.completedAt).toBeDefined();
            expect(toolMsg?.tool?.result).toEqual({ error: 'Dangerous command' });
        });

        it('should handle app loading flow: tool loaded first, then AgentState with canceled permission', () => {
            const state = createReducer();
            
            // Step 1: Load tool message first
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'sleep 3600' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            const messages = [toolMessage];
            reducer(state, messages);
            
            // Step 2: AgentState arrives with canceled permission
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'sleep 3600' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'sleep 3600' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'canceled',
                        reason: 'User canceled'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState);
            
            // Should update the existing tool with canceled permission
            expect(result2.messages).toHaveLength(1);
            
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            const toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('canceled');
            expect(toolMsg?.tool?.permission?.reason).toBe('User canceled');
            expect(toolMsg?.tool?.state).toBe('error'); // Should change to error
            expect(toolMsg?.tool?.completedAt).toBeDefined();
            expect(toolMsg?.tool?.result).toEqual({ error: 'User canceled' });
        });

        it('should handle permission state transitions correctly', () => {
            const state = createReducer();
            
            // Start with pending permission
            const agentState1: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'echo test' },
                        createdAt: 1000
                    }
                }
            };
            
            const result1 = reducer(state, [], agentState1);
            expect(result1.messages).toHaveLength(1);
            
            const permMsgId = state.toolIdToMessageId.get('tool-1');
            let msg = state.messages.get(permMsgId!);
            expect(msg?.tool?.permission?.status).toBe('pending');
            expect(msg?.tool?.state).toBe('running');
            
            // Transition to approved
            const agentState2: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'echo test' },
                        createdAt: 1000,
                        completedAt: 2000,
                        status: 'approved'
                    }
                }
            };
            
            const result2 = reducer(state, [], agentState2);
            expect(result2.messages).toHaveLength(1);
            
            msg = state.messages.get(permMsgId!);
            expect(msg?.tool?.permission?.status).toBe('approved');
            expect(msg?.tool?.state).toBe('running'); // Should stay running
            expect(msg?.tool?.completedAt).toBeNull(); // Not completed yet
            
            // Now simulate a different scenario: transition from pending to denied
            const state2 = createReducer();
            const agentState3: AgentState = {
                requests: {
                    'tool-2': {
                        tool: 'Bash',
                        arguments: { command: 'echo denied' },
                        createdAt: 3000
                    }
                }
            };
            
            reducer(state2, [], agentState3);
            
            const agentState4: AgentState = {
                completedRequests: {
                    'tool-2': {
                        tool: 'Bash',
                        arguments: { command: 'echo denied' },
                        createdAt: 3000,
                        completedAt: 4000,
                        status: 'denied',
                        reason: 'Not allowed'
                    }
                }
            };
            
            const result4 = reducer(state2, [], agentState4);
            expect(result4.messages).toHaveLength(1);
            
            const permMsgId2 = state2.toolIdToMessageId.get('tool-2');
            const msg2 = state2.messages.get(permMsgId2!);
            expect(msg2?.tool?.permission?.status).toBe('denied');
            expect(msg2?.tool?.state).toBe('error'); // Should change to error
            expect(msg2?.tool?.completedAt).toBe(4000);
            expect(msg2?.tool?.result).toEqual({ error: 'Not allowed' });
        });

        it('should handle finished tool: completed successfully, then AgentState with approved permission', () => {
            const state = createReducer();
            
            // Step 1: Load tool message that's already completed
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'echo success' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }]
            };
            
            // Tool result message
            const resultMessage: NormalizedMessage = {
                id: 'msg-2',
                localId: null,
                createdAt: 2000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'tool-1',
                    content: 'success\n',
                    is_error: false,
                    uuid: 'tool-uuid-2',
                    parentUUID: null
                }]
            };
            
            const messages = [toolMessage, resultMessage];
            reducer(state, messages);
            
            // Verify tool is completed
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            let toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.state).toBe('completed');
            expect(toolMsg?.tool?.result).toBe('success\n');
            expect(toolMsg?.tool?.permission).toBeUndefined();
            
            // Step 2: AgentState arrives with approved permission
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'echo success' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'echo success' },
                        createdAt: 1000,
                        completedAt: 1400,
                        status: 'approved'
                    }
                }
            };
            
            const result = reducer(state, [], agentState);
            
            // Permission should be attached but tool should remain completed
            expect(result.messages).toHaveLength(1);
            toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('approved');
            expect(toolMsg?.tool?.state).toBe('completed'); // Should stay completed
            expect(toolMsg?.tool?.result).toBe('success\n'); // Result unchanged
        });

        it('should handle finished tool: completed successfully, then AgentState with denied permission', () => {
            const state = createReducer();
            
            // Step 1: Load completed tool
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'rm important.txt' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }]
            };
            
            const resultMessage: NormalizedMessage = {
                id: 'msg-2',
                localId: null,
                createdAt: 2000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'tool-1',
                    content: 'file removed',
                    is_error: false,
                    uuid: 'tool-uuid-2',
                    parentUUID: null
                }]
            };
            
            reducer(state, [toolMessage, resultMessage]);
            
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            let toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.state).toBe('completed');
            
            // Step 2: AgentState with denied permission (too late!)
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'rm important.txt' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'rm important.txt' },
                        createdAt: 1000,
                        completedAt: 1400,
                        status: 'denied',
                        reason: 'Dangerous operation'
                    }
                }
            };
            
            reducer(state, [], agentState);
            
            // Tool should NOT change to error (already executed)
            toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('denied');
            expect(toolMsg?.tool?.permission?.reason).toBe('Dangerous operation');
            expect(toolMsg?.tool?.state).toBe('completed'); // Should stay completed, not error
            expect(toolMsg?.tool?.result).toBe('file removed'); // Result unchanged
        });

        it('should handle finished tool: errored, then AgentState with approved permission', () => {
            const state = createReducer();
            
            // Step 1: Load tool that errored
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'cat /nonexistent' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }]
            };
            
            const errorMessage: NormalizedMessage = {
                id: 'msg-2',
                localId: null,
                createdAt: 2000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'tool-1',
                    content: 'File not found',
                    is_error: true,
                    uuid: 'tool-uuid-2',
                    parentUUID: null
                }]
            };
            
            reducer(state, [toolMessage, errorMessage]);
            
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            let toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.state).toBe('error');
            expect(toolMsg?.tool?.result).toBe('File not found');
            
            // Step 2: AgentState with approved permission (too late to help)
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'cat /nonexistent' },
                        createdAt: 1000,
                        completedAt: 1400,
                        status: 'approved'
                    }
                }
            };
            
            reducer(state, [], agentState);
            
            // Permission attached but error state maintained
            toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('approved');
            expect(toolMsg?.tool?.state).toBe('error'); // Should stay error
            expect(toolMsg?.tool?.result).toBe('File not found'); // Error unchanged
        });

        it('should handle finished tool: errored, then AgentState with denied permission', () => {
            const state = createReducer();
            
            // Step 1: Load tool that errored
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'sudo rm -rf /' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }]
            };
            
            const errorMessage: NormalizedMessage = {
                id: 'msg-2',
                localId: null,
                createdAt: 2000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'tool-1',
                    content: 'Permission denied',
                    is_error: true,
                    uuid: 'tool-uuid-2',
                    parentUUID: null
                }]
            };
            
            reducer(state, [toolMessage, errorMessage]);
            
            // Step 2: AgentState with denied permission
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'sudo rm -rf /' },
                        createdAt: 1000,
                        completedAt: 1400,
                        status: 'denied',
                        reason: 'Extremely dangerous'
                    }
                }
            };
            
            reducer(state, [], agentState);
            
            // Both permission and error should be present
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            const toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('denied');
            expect(toolMsg?.tool?.permission?.reason).toBe('Extremely dangerous');
            expect(toolMsg?.tool?.state).toBe('error');
            expect(toolMsg?.tool?.result).toBe('Permission denied'); // Original error
        });

        it('should handle finished tool: with multiple messages in sequence', () => {
            const state = createReducer();
            
            // Step 1: Tool call
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1500,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }]
            };
            
            reducer(state, [toolMessage]);
            
            // Step 2: Tool result arrives
            const resultMessage: NormalizedMessage = {
                id: 'msg-2',
                localId: null,
                createdAt: 2000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'tool-1',
                    content: 'file1.txt\nfile2.txt',
                    is_error: false,
                    uuid: 'tool-uuid-2',
                    parentUUID: null
                }]
            };
            
            reducer(state, [resultMessage]);
            
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            let toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.state).toBe('completed');
            expect(toolMsg?.tool?.result).toBe('file1.txt\nfile2.txt');
            
            // Step 3: AgentState arrives later with permission info
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000
                    }
                },
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1000,
                        completedAt: 1400,
                        status: 'approved'
                    }
                }
            };
            
            const result = reducer(state, [], agentState);
            
            // Permission should be attached to completed tool
            expect(result.messages).toHaveLength(1);
            toolMsg = state.messages.get(toolMsgId!);
            expect(toolMsg?.tool?.permission?.status).toBe('approved');
            expect(toolMsg?.tool?.state).toBe('completed');
            expect(toolMsg?.tool?.result).toBe('file1.txt\nfile2.txt');
        });

        it('should handle real-world scenario: messages and AgentState received simultaneously', () => {
            const state = createReducer();
            
            // Simulate a tool call message from the agent
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 1000,
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'ls -la' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }],
                isSidechain: false
            };
            
            // AgentState with the pending permission for the same tool
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 900  // Permission requested before the tool call
                    }
                }
            };
            
            // Process both simultaneously (as would happen when loading from storage)
            const messages = [toolMessage];
            const result = reducer(state, messages, agentState);
            
            // Should create exactly ONE message, not two
            expect(result.messages).toHaveLength(1);
            expect(state.messages.size).toBe(1);
            
            // The message should be the tool call with the permission attached
            const messageId = state.toolIdToMessageId.get('tool-1');
            expect(messageId).toBeDefined();
            
            const message = state.messages.get(messageId!);
            expect(message?.tool?.name).toBe('Bash');
            expect(message?.tool?.permission?.status).toBe('pending');
            expect(message?.tool?.permission?.id).toBe('tool-1');
        });

        it('should retroactively match permissions when tools are processed without AgentState initially', () => {
            const state = createReducer();
            
            // Step 1: Process tool messages WITHOUT AgentState (simulating messages loading before session)
            const toolMessage: NormalizedMessage = {
                id: 'msg-1',
                localId: null,
                createdAt: 2000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-1',
                    name: 'Bash',
                    input: { command: 'echo hello' },
                    description: null,
                    uuid: 'tool-uuid-1',
                    parentUUID: null
                }]
            };
            
            // Process WITHOUT AgentState (undefined)
            const result1 = reducer(state, [toolMessage], undefined);
            
            // Should create a tool message WITHOUT permission
            expect(result1.messages).toHaveLength(1);
            expect(result1.messages[0].kind).toBe('tool-call');
            if (result1.messages[0].kind === 'tool-call') {
                expect(result1.messages[0].tool.permission).toBeUndefined();
                expect(result1.messages[0].tool.state).toBe('running');
            }
            
            // Verify tool is registered in state
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            
            // Step 2: Later, AgentState arrives with permission for this tool
            const agentState: AgentState = {
                requests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'echo hello' },
                        createdAt: 1000  // Permission was requested BEFORE the tool ran
                    }
                }
            };
            
            // Process with AgentState but no new messages
            const result2 = reducer(state, [], agentState);
            
            // The reducer SHOULD match the permission to the existing tool
            expect(result2.messages).toHaveLength(1);
            expect(result2.messages[0].kind).toBe('tool-call');
            if (result2.messages[0].kind === 'tool-call') {
                // The existing tool should now have the permission attached
                expect(result2.messages[0].tool.permission?.status).toBe('pending');
                expect(result2.messages[0].tool.permission?.id).toBe('tool-1');
            }
            
            // Should still only have ONE message - the tool was updated
            expect(state.messages.size).toBe(1);
            
            // The original tool message should now have permission
            const originalTool = state.messages.get(toolMsgId!);
            expect(originalTool?.tool?.permission).toBeDefined();
            expect(originalTool?.tool?.permission?.status).toBe('pending');
            
            // The permission should be linked to the existing tool
            const permMsgId = state.toolIdToMessageId.get('tool-1');
            expect(permMsgId).toBeDefined();
            expect(permMsgId).toBe(toolMsgId); // Same message ID
        });

        it('should handle the full race condition scenario: messages load, then session with AgentState, then new message', () => {
            const state = createReducer();
            
            // Step 1: Messages load WITHOUT AgentState (session hasn't arrived yet)
            const existingMessages: NormalizedMessage[] = [
                // User message
                {
                    id: 'user-1',
                    localId: 'local-1',
                    createdAt: 1000,
                    role: 'user',
                    isSidechain: false,
                    content: {
                        type: 'text',
                        text: 'Please list files'
                    }
                },
                // Tool call that should have permission
                {
                    id: 'tool-msg-1',
                    localId: null,
                    createdAt: 2000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-1',
                        name: 'Bash',
                        input: { command: 'ls -la' },
                        description: 'List files',
                        uuid: 'tool-uuid-1',
                        parentUUID: null
                    }]
                },
                // Tool result
                {
                    id: 'result-1',
                    localId: null,
                    createdAt: 3000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-1',
                        content: 'file1.txt\nfile2.txt',
                        is_error: false,
                        uuid: 'result-uuid-1',
                        parentUUID: null
                    }]
                }
            ];
            
            // Process messages WITHOUT AgentState
            const result1 = reducer(state, existingMessages, undefined);
            
            // Should create user message and tool message
            expect(result1.messages.length).toBeGreaterThanOrEqual(2);
            
            // Find the tool message
            const toolMsg = result1.messages.find(m => m.kind === 'tool-call');
            expect(toolMsg).toBeDefined();
            if (toolMsg?.kind === 'tool-call') {
                expect(toolMsg.tool.permission).toBeUndefined(); // No permission yet
                expect(toolMsg.tool.state).toBe('completed'); // Tool completed
                expect(toolMsg.tool.result).toBe('file1.txt\nfile2.txt');
            }
            
            // Step 2: Session arrives with AgentState containing permission info
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { command: 'ls -la' },
                        createdAt: 1500,
                        completedAt: 1800,
                        status: 'approved'
                    }
                }
            };
            
            // Process AgentState (simulating session arrival)
            const result2 = reducer(state, [], agentState);
            
            // Should update the existing tool with permission info
            expect(result2.messages).toHaveLength(1);
            if (result2.messages[0].kind === 'tool-call') {
                expect(result2.messages[0].tool.permission?.status).toBe('approved');
                // The tool should still be completed
                expect(result2.messages[0].tool.state).toBe('completed');
            }
            
            // Step 3: User sends a new message, triggering a new reducer call
            const newUserMessage: NormalizedMessage = {
                id: 'user-2',
                localId: 'local-2',
                createdAt: 4000,
                role: 'user',
                isSidechain: false,
                content: {
                    type: 'text',
                    text: 'Thanks!'
                }
            };
            
            // Process new message WITH AgentState (as would happen in real app)
            const result3 = reducer(state, [newUserMessage], agentState);
            
            // Should only create the new user message
            expect(result3.messages).toHaveLength(1);
            expect(result3.messages[0].kind).toBe('user-text');
            
            // The tool and permission should be the SAME message (matched correctly)
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            expect(state.toolIdToMessageId.has('tool-1')).toBe(true);
            
            const toolMsgId = state.toolIdToMessageId.get('tool-1');
            const permMsgId = state.toolIdToMessageId.get('tool-1');
            expect(toolMsgId).toBe(permMsgId); // Same message - properly matched!
        });
    });

    describe('session protocol lifecycle and subagent sidechains', () => {
        it('sets hasReadyEvent for ready events without creating visible messages', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'ready-1',
                localId: null,
                createdAt: 1000,
                role: 'event',
                content: { type: 'ready' },
                isSidechain: false
            }]);

            expect(result.messages).toHaveLength(0);
            expect(result.hasReadyEvent).toBe(true);
        });

        it('hides turn-start lifecycle messages', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'turn-start-1',
                localId: null,
                createdAt: 1000,
                role: 'event',
                content: { type: 'message', message: 'Turn started' },
                isSidechain: false
            }]);

            expect(result.messages).toHaveLength(0);
        });

        it('nests subagent-linked sidechain messages under parent tool calls', () => {
            const state = createReducer();
            const result = reducer(state, [
                {
                    id: 'parent-msg',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-parent',
                        name: 'Task',
                        input: { prompt: 'Inspect auth flow' },
                        description: null,
                        uuid: 'parent-uuid',
                        parentUUID: null
                    }]
                },
                {
                    id: 'child-msg',
                    localId: null,
                    createdAt: 1100,
                    role: 'agent',
                    isSidechain: true,
                    content: [{
                        type: 'text',
                        text: 'Subagent output',
                        uuid: 'child-uuid',
                        parentUUID: 'tool-parent'
                    }]
                }
            ]);

            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('tool-call');
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].children).toHaveLength(1);
                expect(result.messages[0].children[0].kind).toBe('agent-text');
                if (result.messages[0].children[0].kind === 'agent-text') {
                    expect(result.messages[0].children[0].text).toBe('Subagent output');
                }
            }
        });

        it('nests Agent sidechains via sessionSubagent and suppresses the duplicated prompt echo', () => {
            const state = createReducer();
            const result = reducer(state, [
                {
                    id: 'agent-parent-msg',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-agent-parent',
                        name: 'Agent',
                        input: {
                            description: 'Add translations for switchMachinesHint',
                            prompt: 'Add translations for switchMachinesHint',
                            sessionSubagent: 'session-subagent-1',
                        },
                        description: 'Add translations for switchMachinesHint',
                        uuid: 'agent-parent-uuid',
                        parentUUID: null
                    }]
                },
                {
                    id: 'agent-prompt-echo',
                    localId: null,
                    createdAt: 1100,
                    role: 'agent',
                    isSidechain: true,
                    content: [{
                        type: 'text',
                        text: 'Add translations for switchMachinesHint',
                        uuid: 'agent-prompt-uuid',
                        parentUUID: 'session-subagent-1'
                    }]
                },
                {
                    id: 'agent-child-tool',
                    localId: null,
                    createdAt: 1200,
                    role: 'agent',
                    isSidechain: true,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-read-child',
                        name: 'Read',
                        input: { file_path: '/tmp/example.ts' },
                        description: null,
                        uuid: 'agent-child-tool-uuid',
                        parentUUID: 'session-subagent-1'
                    }]
                }
            ]);

            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].kind).toBe('tool-call');
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].tool.name).toBe('Agent');
                expect(result.messages[0].children).toHaveLength(1);
                expect(result.messages[0].children[0].kind).toBe('tool-call');
                if (result.messages[0].children[0].kind === 'tool-call') {
                    expect(result.messages[0].children[0].tool.name).toBe('Read');
                }
            }
        });
    });

    describe('TodoWrite latestTodos handling', () => {
        it('does not update todos from a running TodoWrite input', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'todo-call-only',
                localId: null,
                createdAt: 1000,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-todos',
                    name: 'TodoWrite',
                    input: {
                        todos: [{
                            content: 'Do the thing',
                            status: 'pending'
                        }]
                    },
                    description: null,
                    uuid: 'tool-uuid',
                    parentUUID: null
                }]
            }]);

            expect(result.todos).toBeUndefined();
        });

        it('updates todos from successful TodoWrite result newTodos', () => {
            const state = createReducer();
            const result = reducer(state, [
                {
                    id: 'todo-call',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-success',
                        name: 'TodoWrite',
                        input: {
                            todos: [{
                                content: 'Old task state',
                                status: 'pending'
                            }]
                        },
                        description: null,
                        uuid: 'tool-uuid-success',
                        parentUUID: null
                    }]
                },
                {
                    id: 'todo-result',
                    localId: null,
                    createdAt: 1010,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-success',
                        content: {
                            oldTodos: [],
                            newTodos: [{
                                content: 'New authoritative task state',
                                status: 'completed'
                            }]
                        },
                        is_error: false,
                        uuid: 'tool-uuid-success',
                        parentUUID: null
                    }]
                }
            ]);

            expect(result.todos).toEqual([{
                content: 'New authoritative task state',
                status: 'completed'
            }]);
        });

        it('ignores malformed TodoWrite input that later fails validation', () => {
            const state = createReducer();
            const result = reducer(state, [
                {
                    id: 'bad-todo-call',
                    localId: null,
                    createdAt: 1000,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-call',
                        id: 'tool-bad',
                        name: 'TodoWrite',
                        input: {
                            todos: '[{"content":"Broken","status":"pending"}]'
                        },
                        description: null,
                        uuid: 'tool-uuid-bad',
                        parentUUID: null
                    }]
                },
                {
                    id: 'bad-todo-result',
                    localId: null,
                    createdAt: 1010,
                    role: 'agent',
                    isSidechain: false,
                    content: [{
                        type: 'tool-result',
                        tool_use_id: 'tool-bad',
                        content: 'InputValidationError',
                        is_error: true,
                        uuid: 'tool-uuid-bad',
                        parentUUID: null
                    }]
                }
            ]);

            expect(result.todos).toBeUndefined();
        });
    });

    describe('message ordering (seq / out-of-order arrival)', () => {
        // Helpers mirror how sync.ts builds NormalizedMessages: fetched
        // messages carry the server seq; the storage layer then merges the
        // reducer output into a map and sorts with compareMessagesNewestFirst.
        const userMsg = (id: string, seq: number, createdAt: number, text: string): NormalizedMessage => ({
            id,
            localId: null,
            createdAt,
            seq,
            role: 'user',
            content: { type: 'text', text },
            isSidechain: false
        });
        const agentText = (id: string, seq: number, createdAt: number, text: string): NormalizedMessage => ({
            id,
            localId: null,
            createdAt,
            seq,
            role: 'agent',
            content: [{ type: 'text', text, uuid: `${id}-uuid`, parentUUID: null }],
            isSidechain: false
        } as NormalizedMessage);

        // Accumulate reducer output the same way storage.applyMessages does,
        // then return ids sorted for display (newest first).
        const displayOrder = (state: ReturnType<typeof createReducer>, batches: NormalizedMessage[][]): string[] => {
            const map: Record<string, Message> = {};
            for (const batch of batches) {
                const result = reducer(state, batch);
                for (const message of result.messages) {
                    map[message.id] = message;
                }
            }
            return Object.values(map)
                .sort(compareMessagesNewestFirst)
                .map((m) => (state.messages.get(m.id)?.realID ?? m.id));
        };

        it('propagates server seq onto produced messages', () => {
            const state = createReducer();
            const result = reducer(state, [userMsg('m1', 7, 1000, 'hi')]);
            expect(result.messages).toHaveLength(1);
            expect(result.messages[0].seq).toBe(7);
            expect(typeof result.messages[0].sortOrder).toBe('number');
        });

        it('orders a backward-paginated history correctly (pages arrive newest-first, DESC within page)', () => {
            const state = createReducer();
            // Conversation order: seq 1..4. Server returns backward pages:
            // page 1 = [4, 3] (newest first), page 2 = [2, 1] — the older
            // page is applied AFTER the newer one, so pure insertion order
            // is the reverse of conversation order.
            const order = displayOrder(state, [
                [agentText('m4', 4, 4000, 'four'), agentText('m3', 3, 3000, 'three')],
                [agentText('m2', 2, 2000, 'two'), agentText('m1', 1, 1000, 'one')]
            ]);
            // Newest first for the inverted list.
            expect(order).toEqual(['m4', 'm3', 'm2', 'm1']);
        });

        it('orders a batch that ties on createdAt by seq (server stamps a POSTed batch with one timestamp)', () => {
            const state = createReducer();
            const T = 5000;
            // Live/forward delivery: ascending seq, identical createdAt.
            const ascending = displayOrder(createReducer(), [[
                agentText('a1', 10, T, 'first'),
                agentText('a2', 11, T, 'second'),
                agentText('a3', 12, T, 'third')
            ]]);
            expect(ascending).toEqual(['a3', 'a2', 'a1']);

            // Backfill delivery of the same batch: descending seq. The final
            // order must be identical regardless of arrival direction.
            const descending = displayOrder(state, [[
                agentText('a3', 12, T, 'third'),
                agentText('a2', 11, T, 'second'),
                agentText('a1', 10, T, 'first')
            ]]);
            expect(descending).toEqual(['a3', 'a2', 'a1']);
        });

        it('keeps realtime messages after older backfilled history', () => {
            const state = createReducer();
            // Initial latest page (seq 3,4 newest-first), then a realtime
            // message (seq 5), then the older backfill page (seq 1,2) lands
            // last — insertion order is thoroughly shuffled.
            const order = displayOrder(state, [
                [agentText('m4', 4, 4000, 'four'), agentText('m3', 3, 3000, 'three')],
                [userMsg('m5', 5, 5000, 'five')],
                [agentText('m2', 2, 2000, 'two'), agentText('m1', 1, 1000, 'one')]
            ]);
            expect(order).toEqual(['m5', 'm4', 'm3', 'm2', 'm1']);
        });

        it('orders blocks of one source message by content order when seq and createdAt tie', () => {
            const state = createReducer();
            const result = reducer(state, [{
                id: 'multi',
                localId: null,
                createdAt: 1000,
                seq: 42,
                role: 'agent',
                content: [
                    { type: 'text', text: 'let me check', uuid: 'u1', parentUUID: null },
                    { type: 'tool-call', id: 'tool-1', name: 'Bash', input: { command: 'ls' }, description: null, uuid: 'u2', parentUUID: null }
                ],
                isSidechain: false
            } as NormalizedMessage]);
            expect(result.messages).toHaveLength(2);

            const sorted = [...result.messages].sort(compareMessagesNewestFirst);
            // Newest-first: the tool call (later block) must precede the text.
            expect(sorted[0].kind).toBe('tool-call');
            expect(sorted[1].kind).toBe('agent-text');
        });

        it('falls back to createdAt when a message has no seq (locally synthesized)', () => {
            const state = createReducer();
            const local: NormalizedMessage = {
                id: 'local-1',
                localId: 'local-1',
                createdAt: 2500,
                role: 'user',
                content: { type: 'text', text: 'optimistic' },
                isSidechain: false
            };
            const order = displayOrder(state, [
                [agentText('m2', 2, 2000, 'two'), agentText('m1', 1, 1000, 'one')],
                [local],
                [agentText('m3', 3, 3000, 'three')]
            ]);
            expect(order).toEqual(['m3', 'local-1', 'm2', 'm1']);
        });
    });

    describe('pendingToolResults orphan pairing (backward backfill)', () => {
        // Backward backfill paginates newest→oldest: a page containing a
        // tool-result can be reduced before the (older) page containing its
        // tool-call. These specs pin the stash-and-flush mechanism that keeps
        // such tools from rendering "running" forever.

        function toolCallMsg(msgId: string, toolId: string, createdAt: number, name = 'Test', input: any = { test: true }, seq?: number): NormalizedMessage {
            return {
                id: msgId,
                localId: null,
                createdAt,
                ...(seq !== undefined ? { seq } : {}),
                role: 'agent',
                content: [{
                    type: 'tool-call',
                    id: toolId,
                    name,
                    input,
                    description: null,
                    uuid: `${msgId}-uuid`,
                    parentUUID: null
                }],
                isSidechain: false
            };
        }

        function toolResultMsg(msgId: string, toolId: string, createdAt: number, content: any = 'ok', isError = false, permissions?: any, seq?: number): NormalizedMessage {
            return {
                id: msgId,
                localId: null,
                createdAt,
                ...(seq !== undefined ? { seq } : {}),
                role: 'agent',
                content: [{
                    type: 'tool-result',
                    tool_use_id: toolId,
                    content,
                    is_error: isError,
                    uuid: `${msgId}-uuid`,
                    parentUUID: null,
                    ...(permissions ? { permissions } : {})
                }],
                isSidechain: false
            };
        }

        it('flushes an orphan error result as error state', () => {
            const state = createReducer();
            reducer(state, [toolResultMsg('r1', 'tool-1', 2000, { error: 'boom' }, true)]);
            expect(state.pendingToolResults.has('tool-1')).toBe(true);

            const result = reducer(state, [toolCallMsg('c1', 'tool-1', 1000)]);
            expect(result.messages).toHaveLength(1);
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].tool.state).toBe('error');
                expect(result.messages[0].tool.result).toEqual({ error: 'boom' });
                expect(result.messages[0].tool.completedAt).toBe(2000);
            }
            expect(state.pendingToolResults.size).toBe(0);
        });

        it('applies permissions carried by an orphan result on flush', () => {
            const state = createReducer();
            reducer(state, [toolResultMsg('r1', 'tool-1', 2000, 'done', false, {
                date: 1500,
                result: 'approved',
                mode: 'default',
                decision: 'approved'
            })]);

            const result = reducer(state, [toolCallMsg('c1', 'tool-1', 1000)]);
            expect(result.messages).toHaveLength(1);
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].tool.state).toBe('completed');
                expect(result.messages[0].tool.permission?.status).toBe('approved');
                expect(result.messages[0].tool.permission?.date).toBe(1500);
                expect(result.messages[0].tool.permission?.decision).toBe('approved');
            }
        });

        it('does not let a flushed orphan overwrite a permission-denied tool', () => {
            const state = createReducer();
            // Orphan result stashed first (newest page).
            reducer(state, [toolResultMsg('r1', 'tool-1', 3000, 'late success', false)]);

            // Tool call arrives with a stored denied permission: the tool is
            // finalized as error immediately and must stay that way.
            const agentState: AgentState = {
                completedRequests: {
                    'tool-1': {
                        tool: 'Bash',
                        arguments: { test: true },
                        createdAt: 500,
                        completedAt: 800,
                        status: 'denied',
                        reason: 'Not allowed'
                    }
                }
            };
            const result = reducer(state, [toolCallMsg('c1', 'tool-1', 1000, 'Bash')], agentState);

            const toolMsg = result.messages.find(m => m.kind === 'tool-call');
            expect(toolMsg).toBeDefined();
            if (toolMsg?.kind === 'tool-call') {
                expect(toolMsg.tool.state).toBe('error');
                expect(toolMsg.tool.result).toEqual({ error: 'Not allowed' });
                expect(toolMsg.tool.permission?.status).toBe('denied');
            }
            // Stash is consumed either way — no leak.
            expect(state.pendingToolResults.size).toBe(0);
        });

        it('updates latestTodos when a TodoWrite orphan result is flushed', () => {
            const state = createReducer();
            const newTodos = [
                { id: '1', content: 'todo A', status: 'pending', priority: 'high' }
            ];
            reducer(state, [toolResultMsg('r1', 'tool-1', 2000, { newTodos }, false)]);
            expect(state.latestTodos).toBeUndefined();

            const result = reducer(state, [toolCallMsg('c1', 'tool-1', 1000, 'TodoWrite', { todos: newTodos })]);
            expect(result.messages).toHaveLength(1);
            expect(state.latestTodos?.todos).toEqual(newTodos);
            expect(state.latestTodos?.timestamp).toBe(2000);
        });

        it('pairs multiple orphans across a realistic backward-paginated backfill', () => {
            const state = createReducer();
            // Page 1 (newest): both results, DESC within page.
            reducer(state, [
                toolResultMsg('r2', 'tool-2', 4000, 'out-2', false, undefined, 40),
                toolResultMsg('r1', 'tool-1', 3000, 'out-1', false, undefined, 30)
            ]);
            expect(state.pendingToolResults.size).toBe(2);

            // Page 2 (older): both tool calls, DESC within page.
            const result = reducer(state, [
                toolCallMsg('c2', 'tool-2', 2000, 'Read', { file: 'b' }, 20),
                toolCallMsg('c1', 'tool-1', 1000, 'Read', { file: 'a' }, 10)
            ]);
            expect(state.pendingToolResults.size).toBe(0);

            const tools = result.messages.filter(m => m.kind === 'tool-call');
            expect(tools).toHaveLength(2);
            for (const t of tools) {
                if (t.kind === 'tool-call') {
                    expect(t.tool.state).toBe('completed');
                }
            }

            // And the final display order (newest-first) follows server seq.
            const bySeq = [...result.messages].sort(compareMessagesNewestFirst);
            expect(bySeq[0].seq).toBe(20);
            expect(bySeq[1].seq).toBe(10);
        });

        it('keeps a later orphan for the same tool id (last write wins in the stash)', () => {
            const state = createReducer();
            reducer(state, [toolResultMsg('r1', 'tool-1', 2000, 'first', false)]);
            reducer(state, [toolResultMsg('r2', 'tool-1', 2500, 'second', false)]);
            expect(state.pendingToolResults.size).toBe(1);

            const result = reducer(state, [toolCallMsg('c1', 'tool-1', 1000)]);
            if (result.messages[0].kind === 'tool-call') {
                expect(result.messages[0].tool.result).toBe('second');
                expect(result.messages[0].tool.completedAt).toBe(2500);
            }
        });
    });
});

describe('B-261: DESC backfill pages are re-ordered before tracing', () => {
    it('nests Agent sidechain children and completes child tool results from a newest-first single batch', () => {
        const state = createReducer();
        const batch: NormalizedMessage[] = [
            {
                id: 'child-read-result',
                localId: null,
                createdAt: 1400,
                seq: 14,
                role: 'agent',
                isSidechain: true,
                content: [{
                    type: 'tool-result',
                    tool_use_id: 'tool-read-child',
                    content: null,
                    is_error: false,
                    uuid: 'child-read-result-uuid',
                    parentUUID: 'session-subagent-desc',
                }],
            },
            {
                id: 'child-read-call',
                localId: null,
                createdAt: 1300,
                seq: 13,
                role: 'agent',
                isSidechain: true,
                content: [{
                    type: 'tool-call',
                    id: 'tool-read-child',
                    name: 'Read',
                    input: { file_path: '/tmp/example.ts' },
                    description: null,
                    uuid: 'child-read-call-uuid',
                    parentUUID: 'session-subagent-desc',
                }],
            },
            {
                id: 'prompt-echo',
                localId: null,
                createdAt: 1200,
                seq: 12,
                role: 'agent',
                isSidechain: true,
                content: [{
                    type: 'text',
                    text: 'Investigate the flaky test',
                    uuid: 'prompt-echo-uuid',
                    parentUUID: 'session-subagent-desc',
                }],
            },
            {
                id: 'agent-parent',
                localId: null,
                createdAt: 1100,
                seq: 11,
                role: 'agent',
                isSidechain: false,
                content: [{
                    type: 'tool-call',
                    id: 'tool-agent-parent-desc',
                    name: 'Agent',
                    input: {
                        description: 'Investigate the flaky test',
                        prompt: 'Investigate the flaky test',
                        sessionSubagent: 'session-subagent-desc',
                    },
                    description: 'Investigate the flaky test',
                    uuid: 'agent-parent-desc-uuid',
                    parentUUID: null,
                }],
            },
        ] as NormalizedMessage[];

        const result = reducer(state, batch);

        // No top-level Read row: the child nests under the Agent card even
        // though the page arrived newest-first (before_seq DESC).
        const toolCalls = result.messages.filter((m) => m.kind === 'tool-call');
        expect(toolCalls).toHaveLength(1);
        expect(toolCalls[0].kind).toBe('tool-call');
        if (toolCalls[0].kind === 'tool-call') {
            expect(toolCalls[0].tool.name).toBe('Agent');
            const children = toolCalls[0].children.filter((c) => c.kind === 'tool-call');
            expect(children).toHaveLength(1);
            if (children[0].kind === 'tool-call') {
                expect(children[0].tool.name).toBe('Read');
                // The child's tool-result (highest seq, first to arrive raw)
                // must complete the child instead of being dropped.
                expect(children[0].tool.state).toBe('completed');
            }
        }
    });
});

describe('B-260-P2: sub-agent lifecycle on the Agent card', () => {
    const SUB = 'ck9x2q1y8000001lbwx7f7q1b';
    function agentCard(seq: number): NormalizedMessage {
        return {
            id: `card-${seq}`, localId: null, createdAt: seq * 100, seq, role: 'agent', isSidechain: false,
            content: [{ type: 'tool-call', id: 'toolu_1', name: 'Agent', input: { description: 'Review', prompt: 'Review', subagent_type: 'Explore', sessionSubagent: SUB }, description: 'Review', uuid: `u-${seq}`, parentUUID: null }],
        } as NormalizedMessage;
    }
    function ev(seq: number, content: Record<string, unknown>): NormalizedMessage {
        return { id: `ev-${seq}`, localId: null, createdAt: seq * 100, seq, role: 'event', isSidechain: false, content: { type: 'subagent', id: SUB, ...content } } as NormalizedMessage;
    }
    const card = (r: ReturnType<typeof reducer>) => r.messages.find((m) => m.kind === 'tool-call') as Extract<Message, { kind: 'tool-call' }> | undefined;

    it('attaches lifecycle to the card and re-renders it on every newer event; newer status wins (completed → running on resume)', () => {
        const state = createReducer();
        reducer(state, [agentCard(1)]);
        let r = reducer(state, [ev(2, { status: 'running', description: 'Review', subagentType: 'Explore' })]);
        expect(card(r)?.subagent).toMatchObject({ status: 'running', subagentType: 'Explore' });
        r = reducer(state, [ev(3, { status: 'running', progress: { toolUses: 4, lastTool: 'Read' } })]);
        expect(card(r)?.subagent).toMatchObject({ status: 'running', progress: { toolUses: 4, lastTool: 'Read' }, subagentType: 'Explore' });
        r = reducer(state, [ev(4, { status: 'completed', result: { text: 'done' }, usage: { toolUses: 9 } })]);
        expect(card(r)?.subagent).toMatchObject({ status: 'completed', result: { text: 'done' }, usage: { toolUses: 9 } });
        r = reducer(state, [ev(5, { status: 'running' })]);
        expect(card(r)?.subagent).toMatchObject({ status: 'running', result: { text: 'done' } });
        r = reducer(state, [ev(1, { status: 'completed' })]);
        expect(card(r)?.subagent?.status).toBe('running');
    });

    it('B-519: the status row stays anchored where the sub-agent started; later events update it in place', () => {
        const state = createReducer();
        reducer(state, [agentCard(1)]);
        reducer(state, [ev(2, { status: 'running', description: 'Review', subagentType: 'Explore' })]);
        reducer(state, [ev(30, { status: 'running', progress: { toolUses: 4 } })]);
        const r = reducer(state, [ev(90, { status: 'completed', result: { text: 'done' } })]);
        const row = [...state.messages.values()].find((m) => m.event?.type === 'subagent')!;
        expect(row.seq).toBe(2);
        expect(row.createdAt).toBe(200);
        expect(row.event).toMatchObject({ status: 'completed' });
        expect(card(r)?.subagent).toMatchObject({ status: 'completed', updatedAt: 9000 });
        // An older backfilled event still loses on status, and may only move the anchor earlier.
        reducer(state, [ev(1, { status: 'running' })]);
        expect(row.seq).toBe(1);
        expect(row.event).toMatchObject({ status: 'completed' });
    });

    it("an old CLI's bare running/completed pills carry no lifecycle payload → the card stays honest (no lifecycle)", () => {
        const state = createReducer();
        reducer(state, [agentCard(1)]);
        const r = reducer(state, [ev(2, { status: 'running' }), ev(3, { status: 'completed' })]);
        expect(card(r)?.subagent).toBeUndefined();
    });
});
