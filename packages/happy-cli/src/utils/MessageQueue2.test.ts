import { describe, it, expect } from 'vitest';
import { MessageQueue2 } from './MessageQueue2';
import { hashObject } from './deterministicJson';
import { claudeModeHash } from '@/claude/claudeModeHash';
import type { EnhancedMode } from '@/claude/loop';

describe('MessageQueue2', () => {
    it('B-940: another session\'s message is a prompt of its own — never joined with the owner\'s text, and not a relaunch', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('owner 1', 'm', undefined, 'o1');
        queue.pushNonUser('[Very Happy session message 1 from "A" s1]\nZ please', 'm', undefined, 'p1');
        queue.push('owner 2', 'm', undefined, 'o2');
        queue.push('owner 3', 'm', undefined, 'o3');

        // B-940b (QA-T P3): the owner's later messages go ahead of the session message.
        const first = await queue.waitForMessagesAndGetAsString();
        expect(first).toMatchObject({ message: 'owner 1\nowner 2\nowner 3', sourceIds: ['o1', 'o2', 'o3'] });
        expect(first).not.toHaveProperty('nonUser');

        const peer = await queue.waitForMessagesAndGetAsString();
        expect(peer).toMatchObject({ message: '[Very Happy session message 1 from "A" s1]\nZ please', sourceIds: ['p1'], nonUser: true, isolate: false });
        expect(queue.size()).toBe(0);
    });

    it('B-940b (QA-T P3): an owner message never waits behind N session messages — it goes ahead of them, in order, and not ahead of the owner\'s own isolated command', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.pushNonUser('peer 1', 'm', undefined, 'p1');
        queue.pushNonUser('peer 2', 'm', undefined, 'p2');
        queue.pushNonUser('peer 3', 'm', undefined, 'p3');
        expect(queue.ownerHead()).toBeNull();
        queue.push('owner A', 'm', undefined, 'oA');
        expect(queue.ownerHead()).toEqual({ modeHash: 'm', isolate: false, message: 'owner A' });
        queue.pushIsolate('/compact', 'm', undefined, 'oC');
        queue.push('owner B', 'm', undefined, 'oB');
        queue.pushNonUser('peer 4', 'm', undefined, 'p4');
        expect(queue.pendingSourceIds()).toEqual(['oA', 'oC', 'oB', 'p1', 'p2', 'p3', 'p4']);
        const order: string[] = [];
        while (queue.size() > 0) order.push((await queue.waitForMessagesAndGetAsString())!.message);
        expect(order).toEqual(['owner A', '/compact', 'owner B', 'peer 1', 'peer 2', 'peer 3', 'peer 4']);
    });

    it('should create a queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        expect(queue.size()).toBe(0);
        expect(queue.isClosed()).toBe(false);
    });

    it('B-854: discardAll reports every queued item with the exit reason and empties the queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const discarded: Array<{ sourceId: string | undefined; reason: string }> = [];
        queue.setOnDiscard((entries) => discarded.push(...entries));
        queue.push('one', 'a', undefined, 'k1');
        queue.push('two', 'b', undefined, 'k2');
        expect(queue.discardAll('restarted')).toBe(2);
        expect(discarded).toEqual([{ sourceId: 'k1', reason: 'restarted' }, { sourceId: 'k2', reason: 'restarted' }]);
        expect(queue.size()).toBe(0);
        expect(queue.discardAll('restarted')).toBe(0);
        expect(discarded).toHaveLength(2);
    });

    it('cancels a pending message by stable source id', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('same text', 'local', undefined, 'message-a');
        queue.push('same text', 'local', undefined, 'message-b');

        expect(queue.cancelPending('message-b', 'same text')).toBe(true);
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('same text');
        expect(queue.size()).toBe(0);
    });

    it('falls back to exact text only for legacy items without a source id', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('legacy', 'local');
        queue.push('legacy', 'local', undefined, 'new-item');

        expect(queue.cancelPending('missing', 'legacy')).toBe(true);
        expect(queue.queue).toHaveLength(1);
        expect(queue.queue[0]?.sourceId).toBe('new-item');
        expect(queue.cancelPending('missing', 'legacy')).toBe(false);
    });

    it('cannot cancel a message after the agent loop collected it', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.push('already running', 'local', undefined, 'message-a');
        await queue.waitForMessagesAndGetAsString();

        expect(queue.cancelPending('message-a', 'already running')).toBe(false);
    });

    it('should push and retrieve messages with same mode', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        queue.push('message1', 'local');
        queue.push('message2', 'local');
        queue.push('message3', 'local');
        
        const result = await queue.waitForMessagesAndGetAsString();
        expect(result).not.toBeNull();
        expect(result?.message).toBe('message1\nmessage2\nmessage3');
        expect(result?.mode).toBe('local');
        expect(queue.size()).toBe(0);
    });

    it('should return only messages with same mode and keep others', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        queue.push('local1', 'local');
        queue.push('local2', 'local');
        queue.push('remote1', 'remote');
        queue.push('remote2', 'remote');
        
        // First call should return local messages
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('local1\nlocal2');
        expect(result1?.mode).toBe('local');
        expect(queue.size()).toBe(2); // remote messages still in queue
        
        // Second call should return remote messages
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('remote1\nremote2');
        expect(result2?.mode).toBe('remote');
        expect(queue.size()).toBe(0);
    });

    it('should handle complex mode objects', async () => {
        interface Mode {
            type: string;
            context?: string;
        }
        
        const queue = new MessageQueue2<Mode>(
            mode => `${mode.type}-${mode.context || 'default'}`
        );
        
        queue.push('message1', { type: 'local' });
        queue.push('message2', { type: 'local' });
        queue.push('message3', { type: 'local', context: 'test' });
        
        // First batch - same mode hash
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1\nmessage2');
        expect(result1?.mode).toEqual({ type: 'local' });
        
        // Second batch - different context
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message3');
        expect(result2?.mode).toEqual({ type: 'local', context: 'test' });
    });

    it('should wait for messages when queue is empty', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        
        // Push messages while waiting
        setTimeout(() => {
            queue.push('delayed1', 'local');
            queue.push('delayed2', 'local');
        }, 10);
        
        const result = await waitPromise;
        expect(result).not.toBeNull();
        expect(result?.message).toBe('delayed1\ndelayed2');
        expect(result?.mode).toBe('local');
    });

    it('should return null when waiting and queue closes', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        
        // Close queue
        setTimeout(() => {
            queue.close();
        }, 10);
        
        const result = await waitPromise;
        expect(result).toBeNull();
    });

    it('should handle abort signal', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Start waiting
        const waitPromise = queue.waitForMessagesAndGetAsString(abortController.signal);
        
        // Abort
        setTimeout(() => {
            abortController.abort();
        }, 10);
        
        const result = await waitPromise;
        expect(result).toBeNull();
    });

    it('should return null immediately if abort signal is already aborted', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Abort before calling
        abortController.abort();
        
        const result = await queue.waitForMessagesAndGetAsString(abortController.signal);
        expect(result).toBeNull();
    });

    it('should handle abort signal with existing messages', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const abortController = new AbortController();
        
        // Add messages
        queue.push('message1', 'local');
        
        // Should return messages even with abort signal
        const result = await queue.waitForMessagesAndGetAsString(abortController.signal);
        expect(result).not.toBeNull();
        expect(result?.message).toBe('message1');
    });

    it('should throw when pushing to closed queue', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        queue.close();
        
        expect(() => queue.push('message', 'local')).toThrow('Cannot push to closed queue');
    });

    it('should handle multiple waiting and pushing cycles', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        // First cycle
        queue.push('cycle1', 'mode1');
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1?.message).toBe('cycle1');
        expect(result1?.mode).toBe('mode1');
        
        // Second cycle with waiting
        const waitPromise = queue.waitForMessagesAndGetAsString();
        queue.push('cycle2', 'mode2');
        const result2 = await waitPromise;
        expect(result2?.message).toBe('cycle2');
        expect(result2?.mode).toBe('mode2');
        
        // Third cycle
        queue.push('cycle3-1', 'mode3');
        queue.push('cycle3-2', 'mode3');
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3?.message).toBe('cycle3-1\ncycle3-2');
        expect(result3?.mode).toBe('mode3');
    });

    it('should batch messages with enhanced mode hashing', async () => {
        
        interface EnhancedMode {
            permissionMode: string;
            model?: string;
            fallbackModel?: string;
            customSystemPrompt?: string;
            appendSystemPrompt?: string;
            allowedTools?: string[];
            disallowedTools?: string[];
        }
        
        const queue = new MessageQueue2<EnhancedMode>(mode => hashObject(mode));
        
        // Push messages with different enhanced mode combinations
        queue.push('message1', { permissionMode: 'default', model: 'sonnet' });
        queue.push('message2', { permissionMode: 'default', model: 'sonnet' }); // Same as message1
        queue.push('message3', { permissionMode: 'default', model: 'haiku' }); // Different model
        queue.push('message4', { permissionMode: 'default', fallbackModel: 'opus' }); // Different fallback model
        queue.push('message5', { permissionMode: 'default', customSystemPrompt: 'You are a helpful assistant' }); // Different system prompt
        queue.push('message6', { permissionMode: 'default', appendSystemPrompt: 'Be concise' }); // Different append prompt
        queue.push('message7', { permissionMode: 'default', allowedTools: ['Read', 'Write'] }); // Different allowed tools
        queue.push('message8', { permissionMode: 'default', disallowedTools: ['Bash'] }); // Different disallowed tools
        
        // First batch - same permission mode and model
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1\nmessage2');
        expect(result1?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        expect(queue.size()).toBe(6); // remaining messages in queue
        
        // Second batch - same permission mode, different model
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message3');
        expect(result2?.mode).toEqual({ permissionMode: 'default', model: 'haiku' });
        expect(queue.size()).toBe(5); // remaining messages
        
        // Third batch - same permission mode, fallback model
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3).not.toBeNull();
        expect(result3?.message).toBe('message4');
        expect(result3?.mode).toEqual({ permissionMode: 'default', fallbackModel: 'opus' });
        expect(queue.size()).toBe(4); // remaining messages
        
        // Fourth batch - same permission mode, custom system prompt
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4).not.toBeNull();
        expect(result4?.message).toBe('message5');
        expect(result4?.mode).toEqual({ permissionMode: 'default', customSystemPrompt: 'You are a helpful assistant' });
        expect(queue.size()).toBe(3); // remaining messages
        
        // Fifth batch - same permission mode, append system prompt
        const result5 = await queue.waitForMessagesAndGetAsString();
        expect(result5).not.toBeNull();
        expect(result5?.message).toBe('message6');
        expect(result5?.mode).toEqual({ permissionMode: 'default', appendSystemPrompt: 'Be concise' });
        expect(queue.size()).toBe(2); // remaining messages
        
        // Sixth batch - same permission mode, allowed tools
        const result6 = await queue.waitForMessagesAndGetAsString();
        expect(result6).not.toBeNull();
        expect(result6?.message).toBe('message7');
        expect(result6?.mode).toEqual({ permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        expect(queue.size()).toBe(1); // one message left
        
        // Seventh batch - same permission mode, disallowed tools
        const result7 = await queue.waitForMessagesAndGetAsString();
        expect(result7).not.toBeNull();
        expect(result7?.message).toBe('message8');
        expect(result7?.mode).toEqual({ permissionMode: 'default', disallowedTools: ['Bash'] });
        expect(queue.size()).toBe(0);
    });

    it('should handle null reset values properly', async () => {
        
        interface EnhancedMode {
            permissionMode: string;
            model?: string;
            customSystemPrompt?: string;
            allowedTools?: string[];
            disallowedTools?: string[];
        }
        
        const queue = new MessageQueue2<EnhancedMode>(mode => hashObject(mode));
        
        // Push messages with null reset behavior
        queue.push('message1', { permissionMode: 'default', model: 'sonnet' });
        queue.push('message2', { permissionMode: 'default', model: undefined }); // Reset
        queue.push('message3', { permissionMode: 'default', customSystemPrompt: 'You are helpful' });
        queue.push('message4', { permissionMode: 'default', customSystemPrompt: undefined }); // Reset
        queue.push('message5', { permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        queue.push('message6', { permissionMode: 'default', allowedTools: undefined }); // Reset
        queue.push('message7', { permissionMode: 'default', disallowedTools: ['Bash'] });
        queue.push('message8', { permissionMode: 'default', disallowedTools: undefined }); // Reset
        
        // First batch - model set
        const result1 = await queue.waitForMessagesAndGetAsString();
        expect(result1).not.toBeNull();
        expect(result1?.message).toBe('message1');
        expect(result1?.mode).toEqual({ permissionMode: 'default', model: 'sonnet' });
        
        // Second batch - model reset (undefined)
        const result2 = await queue.waitForMessagesAndGetAsString();
        expect(result2).not.toBeNull();
        expect(result2?.message).toBe('message2');
        expect(result2?.mode).toEqual({ permissionMode: 'default' }); // No model field
        
        // Third batch - custom system prompt set
        const result3 = await queue.waitForMessagesAndGetAsString();
        expect(result3).not.toBeNull();
        expect(result3?.message).toBe('message3');
        expect(result3?.mode).toEqual({ permissionMode: 'default', customSystemPrompt: 'You are helpful' });
        
        // Fourth batch - custom system prompt reset (undefined)
        const result4 = await queue.waitForMessagesAndGetAsString();
        expect(result4).not.toBeNull();
        expect(result4?.message).toBe('message4');
        expect(result4?.mode).toEqual({ permissionMode: 'default' }); // No customSystemPrompt field
        
        // Fifth batch - allowed tools set
        const result5 = await queue.waitForMessagesAndGetAsString();
        expect(result5).not.toBeNull();
        expect(result5?.message).toBe('message5');
        expect(result5?.mode).toEqual({ permissionMode: 'default', allowedTools: ['Read', 'Write'] });
        
        // Sixth batch - allowed tools reset (undefined)
        const result6 = await queue.waitForMessagesAndGetAsString();
        expect(result6).not.toBeNull();
        expect(result6?.message).toBe('message6');
        expect(result6?.mode).toEqual({ permissionMode: 'default' }); // No allowedTools field
        
        // Seventh batch - disallowed tools set
        const result7 = await queue.waitForMessagesAndGetAsString();
        expect(result7).not.toBeNull();
        expect(result7?.message).toBe('message7');
        expect(result7?.mode).toEqual({ permissionMode: 'default', disallowedTools: ['Bash'] });
        
        // Eighth batch - disallowed tools reset (undefined)
        const result8 = await queue.waitForMessagesAndGetAsString();
        expect(result8).not.toBeNull();
        expect(result8?.message).toBe('message8');
        expect(result8?.mode).toEqual({ permissionMode: 'default' }); // No disallowedTools field
        
        expect(queue.size()).toBe(0);
    });

    it('should notify waiter immediately when message is pushed', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        
        let resolved = false;
        const waitPromise = queue.waitForMessagesAndGetAsString().then(result => {
            resolved = true;
            return result;
        });
        
        // Should not be resolved yet
        expect(resolved).toBe(false);
        
        // Push message
        queue.push('immediate', 'local');
        
        // Give a tiny bit of time for promise to resolve
        await new Promise(resolve => setTimeout(resolve, 0));
        
        expect(resolved).toBe(true);
        const result = await waitPromise;
        expect(result?.message).toBe('immediate');
    });

    it('should batch messages pushed with pushImmediate normally', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Add some regular messages
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        
        // Add an immediate message (does not clear or isolate)
        queue.pushImmediate('immediate', { type: 'A' });
        
        // Add more messages after
        queue.push('message3', { type: 'A' });
        queue.push('message4', { type: 'A' });
        
        // All messages should be batched together since they have the same mode
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('message1\nmessage2\nimmediate\nmessage3\nmessage4');
        expect(batch1?.mode.type).toBe('A');
    });

    it('should isolate messages pushed with pushIsolateAndClear', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Add some regular messages
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        
        // Add an isolated message that clears the queue
        queue.pushIsolateAndClear('isolated', { type: 'A' });
        
        // Add more messages after
        queue.push('message3', { type: 'A' });
        queue.push('message4', { type: 'A' });
        
        // First batch should only contain the isolated message
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('isolated');
        expect(batch1?.mode.type).toBe('A');
        
        // Second batch should contain the messages added after
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('message3\nmessage4');
        expect(batch2?.mode.type).toBe('A');
    });

    it('pushIsolate runs the message alone and keeps what was queued before and after it', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        queue.push('before1', { type: 'A' });
        queue.push('before2', { type: 'A' });
        queue.pushIsolate('/compact', { type: 'A' }, undefined, 'local-compact');
        queue.push('after', { type: 'A' });

        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('before1\nbefore2');
        const compact = await queue.waitForMessagesAndGetAsString();
        expect(compact).toMatchObject({ message: '/compact', isolate: true, sourceIds: ['local-compact'] });
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('after');
    });

    it('should stop batching when hitting isolated message', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Add regular messages
        queue.push('message1', { type: 'A' });
        queue.push('message2', { type: 'A' });
        
        // Manually add an isolated message without clearing (simulating edge case)
        queue.queue.push({
            message: 'isolated',
            mode: { type: 'A' },
            modeHash: 'A',
            isolate: true
        });
        
        // Add more regular messages
        queue.push('message3', { type: 'A' });
        
        // First batch should contain regular messages until the isolated one
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('message1\nmessage2');
        expect(batch1?.mode.type).toBe('A');
        
        // Second batch should only contain the isolated message
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('isolated');
        expect(batch2?.mode.type).toBe('A');
        
        // Third batch should contain messages after the isolated one
        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('message3');
        expect(batch3?.mode.type).toBe('A');
    });

    it('should differentiate between pushImmediate and pushIsolateAndClear behavior', async () => {
        const queue = new MessageQueue2<{ type: string }>((mode) => mode.type);
        
        // Test pushImmediate behavior - does NOT clear queue
        queue.push('before1', { type: 'A' });
        queue.push('before2', { type: 'A' });
        queue.pushImmediate('immediate', { type: 'A' });
        queue.push('after', { type: 'A' });
        
        // All should be batched together
        const batch1 = await queue.waitForMessagesAndGetAsString();
        expect(batch1?.message).toBe('before1\nbefore2\nimmediate\nafter');
        expect(batch1?.mode.type).toBe('A');
        
        // Test pushIsolateAndClear behavior - DOES clear queue and isolate
        queue.push('will-be-cleared1', { type: 'B' });
        queue.push('will-be-cleared2', { type: 'B' });
        queue.pushIsolateAndClear('isolated', { type: 'B' });
        queue.push('after-isolated', { type: 'B' });
        
        // First batch should only be the isolated message
        const batch2 = await queue.waitForMessagesAndGetAsString();
        expect(batch2?.message).toBe('isolated');
        expect(batch2?.mode.type).toBe('B');
        
        // Second batch should be the message added after
        const batch3 = await queue.waitForMessagesAndGetAsString();
        expect(batch3?.message).toBe('after-isolated');
        expect(batch3?.mode.type).toBe('B');
    });
});

describe('MessageQueue2 batching with the real Claude mode hash', () => {
    /**
     * B-292 follow-up. The Claude hasher deliberately omits `model` (claudeRemote
     * switches it live on the running Query, so it needs no relaunch) — but the
     * same hash is ALSO the batching key here. Two messages that differ only in
     * model therefore merge into one turn, and if the batch kept the FIRST
     * item's mode the merged turn would run on the model the user just moved
     * away from: the switch is silently dropped for exactly the turn that
     * carried it. Newest intent wins instead.
     */
    it('merges messages that differ only in model, and keeps the NEWEST model', async () => {
        const queue = new MessageQueue2<EnhancedMode>(claudeModeHash);
        queue.push('first', { permissionMode: 'default', model: 'sonnet' } as EnhancedMode);
        queue.push('then switch', { permissionMode: 'default', model: 'opus' } as EnhancedMode);

        const batch = await queue.waitForMessagesAndGetAsString();
        expect(batch?.message).toBe('first\nthen switch');
        expect(batch?.mode.model).toBe('opus');
    });

    it('still splits on anything that needs a fresh SDK Query', async () => {
        const queue = new MessageQueue2<EnhancedMode>(claudeModeHash);
        queue.push('low', { permissionMode: 'default', effort: 'low' } as EnhancedMode);
        queue.push('max', { permissionMode: 'default', effort: 'max' } as EnhancedMode);

        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('low');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('max');
    });

    it('keeps the newest permission mode too, since only plan/non-plan is hashed', async () => {
        const queue = new MessageQueue2<EnhancedMode>(claudeModeHash);
        queue.push('a', { permissionMode: 'acceptEdits' } as EnhancedMode);
        queue.push('b', { permissionMode: 'bypassPermissions' } as EnhancedMode);

        const batch = await queue.waitForMessagesAndGetAsString();
        expect(batch?.message).toBe('a\nb');
        expect(batch?.mode.permissionMode).toBe('bypassPermissions');
    });
});

describe('MessageQueue2 discard hook (B-332)', () => {
    it('reports cleared source ids on pushIsolateAndClear, and only for items with a source id', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const discarded: Array<{ sourceId: string | undefined; reason: string }> = [];
        queue.setOnDiscard((entries) => discarded.push(...entries));
        queue.push('pending-a', 'local', undefined, 'msg-a');
        queue.push('pending-legacy', 'local'); // no source id → not tombstone-able

        queue.pushIsolateAndClear('/clear', 'local', undefined, 'clear-src');
        expect(queue.size()).toBe(1);

        expect(discarded).toEqual([
            { sourceId: 'msg-a', reason: 'cleared' },
            { sourceId: undefined, reason: 'cleared' },
        ]);
    });

    it('reports aborted source ids on reset()', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        const discarded: Array<{ sourceId: string | undefined; reason: string }> = [];
        queue.setOnDiscard((entries) => discarded.push(...entries));
        queue.push('a', 'local', undefined, 'msg-a');
        queue.push('b', 'local', undefined, 'msg-b');

        queue.reset();
        expect(queue.size()).toBe(0);
        expect(discarded).toEqual([
            { sourceId: 'msg-a', reason: 'aborted' },
            { sourceId: 'msg-b', reason: 'aborted' },
        ]);
    });

    it('does not fire the discard hook when the queue is already empty', () => {
        const queue = new MessageQueue2<string>(mode => mode);
        let fired = 0;
        queue.setOnDiscard(() => { fired += 1; });
        queue.reset();
        queue.pushIsolateAndClear('x', 'local');
        expect(fired).toBe(0);
    });
});

describe('MessageQueue2 idle edge (B-509)', () => {
    it('fires onWait only when a consumer blocks on an EMPTY queue, and isWaiting tracks the block', async () => {
        const queue = new MessageQueue2<string>(mode => mode);
        let waits = 0;
        queue.setOnWait(() => { waits += 1; });
        expect(queue.isWaiting()).toBe(false);
        // A non-empty queue is consumed without waiting: no idle edge.
        queue.push('ready', 'mode');
        expect((await queue.waitForMessagesAndGetAsString())?.message).toBe('ready');
        expect(waits).toBe(0);
        // Empty queue: the consumer blocks → exactly one idle edge, isWaiting true.
        const pending = queue.waitForMessagesAndGetAsString();
        expect(waits).toBe(1);
        expect(queue.isWaiting()).toBe(true);
        queue.push('later', 'mode');
        expect((await pending)?.message).toBe('later');
        expect(queue.isWaiting()).toBe(false);
        expect(waits).toBe(1);
    });
});
