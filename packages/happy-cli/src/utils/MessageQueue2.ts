import { logger } from "@/ui/logger";

/**
 * B-961b: `ref` is the server blob the attachment came from and `path` a copy
 * this machine already staged for it. Retry / edit re-sends the same ref, so
 * staging reuses `path` instead of writing a duplicate file.
 */
export type PendingAttachment = { data: Uint8Array; mimeType: string; name: string; ref?: string; path?: string };

interface QueueItem<T> {
    message: string;
    mode: T;
    modeHash: string;
    isolate?: boolean; // If true, this message must be processed alone
    /** Decoded image attachments owned by *this* message (per-message ownership). */
    attachments?: PendingAttachment[];
    /** Stable source message id supplied by the session transport. */
    sourceId?: string;
    /** B-515 phase 0: Date.now() when the item entered the queue (latency measurement only). */
    enqueuedAt?: number;
    /** B-940: another session's message — a prompt of its own, never joined with the owner's text. */
    nonUser?: boolean;
    /** B-1035: owner steer message — isolated and prioritized ahead of queued non-steer items. */
    steer?: boolean;
}

/**
 * Why the CLI dropped a user message it never ran — the `queue-cancel` reason
 * (B-332). `failed` (B-854): taken off the queue, but the runner could not hand
 * it to the agent (a pre-flight check or the agent's start failed).
 */
export type QueueDiscardReason = 'cleared' | 'aborted' | 'restarted' | 'failed';

export type QueueDiscardEntry = { sourceId: string | undefined; reason: QueueDiscardReason };

/**
 * A mode-aware message queue that stores messages with their modes.
 * Returns consistent batches of messages with the same mode.
 */
export class MessageQueue2<T> {
    public queue: QueueItem<T>[] = []; // Made public for testing
    private waiter: ((hasMessages: boolean) => void) | null = null;
    private closed = false;
    private onMessageHandler: ((message: string, mode: T) => void) | null = null;
    /**
     * B-332: fired for every item the queue itself destroys before it was ever
     * handed to the runner. The runner wires this to a queue-cancel tombstone
     * so the web stops painting a silently-lost message as "queued".
     */
    private onDiscardHandler: ((entries: QueueDiscardEntry[]) => void) | null = null;
    /**
     * B-509: fired when a consumer starts waiting on an EMPTY queue — the
     * runner has finished its turn and has nothing to run. The server-side
     * prompt queue drain uses it as its "idle" edge (utils/promptQueueDrain.ts).
     */
    private onWaitHandler: (() => void) | null = null;
    modeHasher: (mode: T) => string;

    constructor(
        modeHasher: (mode: T) => string,
        onMessageHandler: ((message: string, mode: T) => void) | null = null,
        onDiscardHandler: ((entries: QueueDiscardEntry[]) => void) | null = null
    ) {
        this.modeHasher = modeHasher;
        this.onMessageHandler = onMessageHandler;
        this.onDiscardHandler = onDiscardHandler;
        logger.debug(`[MessageQueue2] Initialized`);
    }

    /**
     * Set a handler that will be called when a message arrives
     */
    setOnMessage(handler: ((message: string, mode: T) => void) | null): void {
        this.onMessageHandler = handler;
    }

    /**
     * Set a handler that will be called when messages are discarded without ever
     * being processed (B-332).
     */
    setOnDiscard(handler: ((entries: QueueDiscardEntry[]) => void) | null): void {
        this.onDiscardHandler = handler;
    }

    /** B-509: observe the consumer blocking on an empty queue. */
    setOnWait(handler: (() => void) | null): void {
        this.onWaitHandler = handler;
    }

    /** B-509: true while a consumer is blocked waiting for the next message. */
    isWaiting(): boolean {
        return this.waiter !== null;
    }

    /** Report the current items as destroyed for `reason` (caller clears next). */
    private notifyDiscard(reason: QueueDiscardReason): void {
        if (this.queue.length === 0) return;
        const entries: QueueDiscardEntry[] = this.queue.map((item) => ({ sourceId: item.sourceId, reason }));
        this.onDiscardHandler?.(entries);
    }

    /**
     * Push a message to the queue with a mode and an optional list of
     * attachments that travel with this message.
     */
    push(message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string): void {
        this.append(message, mode, attachments, sourceId, false);
    }

    /**
     * B-940: push another session's message. It runs as a prompt of its own
     * (never joined with the owner's text around it, so the agent can tell it
     * apart), on the current launch — unlike `pushIsolate`, it is not a reason
     * to relaunch.
     */
    pushNonUser(message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string): void {
        this.append(message, mode, attachments, sourceId, true);
    }

    /**
     * B-940b (QA-T P3): the owner goes first. Another session's messages wait
     * behind everything the owner queued — an owner item is placed ahead of
     * the trailing run of session messages (each a turn of its own), so it
     * never waits N turns behind N of them. Owner items keep their order
     * among themselves; session messages keep theirs.
     */
    private enqueue(item: QueueItem<T>): void {
        if (item.nonUser) {
            this.queue.push(item);
            return;
        }
        let at = this.queue.length;
        while (at > 0 && this.queue[at - 1].nonUser) at -= 1;
        if (at < this.queue.length) logger.debug(`[MessageQueue2] Owner message placed ahead of ${this.queue.length - at} queued session message(s)`);
        this.queue.splice(at, 0, item);
    }

    /** B-940b: the next item is the owner's (not another session's), with its mode hash. */
    ownerHead(): { modeHash: string; isolate: boolean; message: string } | null {
        const head = this.queue[0];
        return head && !head.nonUser ? { modeHash: head.modeHash, isolate: head.isolate ?? false, message: head.message } : null;
    }

    /** B-940b: localIds of everything still queued (received, never handed to the agent). */
    pendingSourceIds(): string[] {
        return this.queue.flatMap((item) => (item.sourceId ? [item.sourceId] : []));
    }

    private append(message: string, mode: T, attachments: PendingAttachment[] | undefined, sourceId: string | undefined, nonUser: boolean): void {
        if (this.closed) {
            throw new Error('Cannot push to closed queue');
        }

        const modeHash = this.modeHasher(mode);
        logger.debug(`[MessageQueue2] push() called with mode hash: ${modeHash}${nonUser ? ' (non-user)' : ''}`);

        this.enqueue({
            message,
            mode,
            modeHash,
            isolate: false,
            attachments,
            sourceId,
            enqueuedAt: Date.now(),
            ...(nonUser ? { nonUser: true } : {}),
        });

        // Trigger message handler if set
        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }

        // Notify waiter if any
        if (this.waiter) {
            logger.debug(`[MessageQueue2] Notifying waiter`);
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] push() completed. Queue size: ${this.queue.length}`);
    }

    /**
     * Push a message immediately without batching delay.
     * Does not clear the queue or enforce isolation.
     */
    pushImmediate(message: string, mode: T): void {
        if (this.closed) {
            throw new Error('Cannot push to closed queue');
        }

        const modeHash = this.modeHasher(mode);
        logger.debug(`[MessageQueue2] pushImmediate() called with mode hash: ${modeHash}`);

        this.queue.push({
            message,
            mode,
            modeHash,
            isolate: false,
            enqueuedAt: Date.now(),
        });

        // Trigger message handler if set
        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }

        // Notify waiter if any
        if (this.waiter) {
            logger.debug(`[MessageQueue2] Notifying waiter for immediate message`);
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] pushImmediate() completed. Queue size: ${this.queue.length}`);
    }

    /**
     * Push a message that must be processed in complete isolation.
     * Clears any pending messages and ensures this message is never batched with others.
     * Used for special commands that require dedicated processing.
     */
    pushIsolateAndClear(message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string): void {
        if (this.closed) {
            throw new Error('Cannot push to closed queue');
        }

        const modeHash = this.modeHasher(mode);
        logger.debug(`[MessageQueue2] pushIsolateAndClear() called with mode hash: ${modeHash} - clearing ${this.queue.length} pending messages`);

        // Clear any pending messages to ensure this message is processed in complete isolation
        this.notifyDiscard('cleared');
        this.queue = [];

        this.queue.push({
            message,
            mode,
            modeHash,
            isolate: true,
            attachments,
            sourceId,
            enqueuedAt: Date.now(),
        });

        // Trigger message handler if set
        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }

        // Notify waiter if any
        if (this.waiter) {
            logger.debug(`[MessageQueue2] Notifying waiter for isolated message`);
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] pushIsolateAndClear() completed. Queue size: ${this.queue.length}`);
    }

    /**
     * Push a message that runs as a turn of its own — never joined with the
     * messages around it — without dropping what is already queued. For agent
     * commands (`/compact`) that only work when they are the whole prompt.
     */
    pushIsolate(message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string): void {
        if (this.closed) {
            throw new Error('Cannot push to closed queue');
        }

        this.enqueue({
            message,
            mode,
            modeHash: this.modeHasher(mode),
            isolate: true,
            attachments,
            sourceId,
            enqueuedAt: Date.now(),
        });

        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }

        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] pushIsolate() completed. Queue size: ${this.queue.length}`);
    }

    /**
     * B-1035: push an owner steer message ahead of queued non-steer items (preserving FIFO among
     * queued steers) so it runs immediately after an active turn is interrupted.
     */
    pushSteer(message: string, mode: T, attachments?: PendingAttachment[], sourceId?: string): void {
        if (this.closed) {
            throw new Error('Cannot push to closed queue');
        }

        const item: QueueItem<T> = {
            message,
            mode,
            modeHash: this.modeHasher(mode),
            isolate: true,
            steer: true,
            attachments,
            sourceId,
            enqueuedAt: Date.now(),
        };
        let at = 0;
        while (at < this.queue.length && this.queue[at].steer) at += 1;
        this.queue.splice(at, 0, item);

        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }

        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] pushSteer() completed. Queue size: ${this.queue.length}`);
    }

    /**
     * Push a message to the beginning of the queue with a mode.
     */
    unshift(message: string, mode: T): void {
        if (this.closed) {
            throw new Error('Cannot unshift to closed queue');
        }

        const modeHash = this.modeHasher(mode);
        logger.debug(`[MessageQueue2] unshift() called with mode hash: ${modeHash}`);

        this.queue.unshift({
            message,
            mode,
            modeHash,
            isolate: false
        });

        // Trigger message handler if set
        if (this.onMessageHandler) {
            this.onMessageHandler(message, mode);
        }

        // Notify waiter if any
        if (this.waiter) {
            logger.debug(`[MessageQueue2] Notifying waiter`);
            const waiter = this.waiter;
            this.waiter = null;
            waiter(true);
        }

        logger.debug(`[MessageQueue2] unshift() completed. Queue size: ${this.queue.length}`);
    }

    /**
     * Reset the queue - clears all messages and resets to empty state
     */
    reset(): void {
        logger.debug(`[MessageQueue2] reset() called. Clearing ${this.queue.length} messages`);
        this.notifyDiscard('aborted');
        this.queue = [];
        this.closed = false;

        // Clear waiter without calling it since we're not closing
        this.waiter = null;
    }

    /**
     * B-854: the runner is leaving — report everything still queued as not run
     * for `reason` and drop it, so no message leaves with the process silently.
     */
    discardAll(reason: QueueDiscardReason): number {
        const count = this.queue.length;
        this.notifyDiscard(reason);
        this.queue = [];
        return count;
    }

    /**
     * Close the queue - no more messages can be pushed
     */
    close(): void {
        logger.debug(`[MessageQueue2] close() called`);
        this.closed = true;

        // Notify any waiting caller
        if (this.waiter) {
            const waiter = this.waiter;
            this.waiter = null;
            waiter(false);
        }
    }

    /**
     * Check if the queue is closed
     */
    isClosed(): boolean {
        return this.closed;
    }

    /**
     * Get the current queue size
     */
    size(): number {
        return this.queue.length;
    }

    /**
     * Remove one message that has not yet been collected by the agent loop.
     * Source id is authoritative. Exact-text fallback only covers items that
     * entered this live process before transport ids were introduced.
     */
    cancelPending(sourceId?: string, exactText?: string): boolean {
        let index = sourceId
            ? this.queue.findIndex((item) => item.sourceId === sourceId)
            : -1;
        if (index < 0 && exactText !== undefined) {
            index = this.queue.findIndex((item) => item.sourceId === undefined && item.message === exactText);
        }
        if (index < 0) return false;
        this.queue.splice(index, 1);
        logger.debug(`[MessageQueue2] Cancelled pending item. Queue size: ${this.queue.length}`);
        return true;
    }

    /**
     * Wait for messages and return all messages with the same mode as a single string
     * Returns { message: string, mode: T } or null if aborted/closed
     */
    async waitForMessagesAndGetAsString(abortSignal?: AbortSignal): Promise<{ message: string, mode: T, isolate: boolean, hash: string, attachments?: PendingAttachment[], enqueuedAt?: number, sourceIds?: string[], nonUser?: boolean } | null> {
        // If we have messages, return them immediately
        if (this.queue.length > 0) {
            return this.collectBatch();
        }

        // If closed or already aborted, return null
        if (this.closed || abortSignal?.aborted) {
            return null;
        }

        // Wait for messages to arrive
        const hasMessages = await this.waitForMessages(abortSignal);

        if (!hasMessages) {
            return null;
        }

        return this.collectBatch();
    }

    /**
     * Collect a batch of messages with the same mode, respecting isolation requirements
     */
    private collectBatch(): { message: string, mode: T, hash: string, isolate: boolean, attachments?: PendingAttachment[], enqueuedAt?: number, sourceIds?: string[], nonUser?: boolean } | null {
        if (this.queue.length === 0) {
            return null;
        }

        const firstItem = this.queue[0];
        const sameModeMessages: string[] = [];
        const collectedAttachments: PendingAttachment[] = [];
        // B-528: source message ids of the batch, in order — the runner tags the
        // agent prompt with the first so a later rewind can find it exactly.
        const sourceIds: string[] = [];
        let mode = firstItem.mode;
        let isolate = firstItem.isolate ?? false;
        const targetModeHash = firstItem.modeHash;
        // Earliest item of the batch = how long the user has been waiting.
        const enqueuedAt = firstItem.enqueuedAt;

        // If the first message requires isolation, only process it alone
        // (B-940: so does another session's message — on its own, not isolated).
        if (firstItem.isolate || firstItem.nonUser) {
            const item = this.queue.shift()!;
            sameModeMessages.push(item.message);
            if (item.sourceId) sourceIds.push(item.sourceId);
            if (item.attachments) collectedAttachments.push(...item.attachments);
            logger.debug(`[MessageQueue2] Collected isolated message with mode hash: ${targetModeHash}`);
        } else {
            // Collect all messages with the same mode until we hit an isolated message
            while (this.queue.length > 0 &&
                this.queue[0].modeHash === targetModeHash &&
                !this.queue[0].isolate &&
                !this.queue[0].nonUser) {
                const item = this.queue.shift()!;
                sameModeMessages.push(item.message);
                if (item.sourceId) sourceIds.push(item.sourceId);
                // NEWEST intent wins. Items in a batch share a hash, so they can
                // differ only in fields the hasher deliberately ignores — for
                // claude that is `model` (applied live by claudeRemote, see
                // claudeModeHash) and non-plan permission modes. Keeping the
                // FIRST item's mode meant a burst that carried a model switch
                // ran the whole merged turn on the model the user just left
                // (B-292); same rule rewriteQueuedPermissionMode already applies
                // to queued permission modes.
                mode = item.mode;
                if (item.attachments) collectedAttachments.push(...item.attachments);
            }
            logger.debug(`[MessageQueue2] Collected batch of ${sameModeMessages.length} messages with mode hash: ${targetModeHash}`);
        }

        // Join all messages with newlines
        const combinedMessage = sameModeMessages.join('\n');

        return {
            message: combinedMessage,
            mode,
            hash: targetModeHash,
            isolate,
            attachments: collectedAttachments.length > 0 ? collectedAttachments : undefined,
            ...(enqueuedAt !== undefined ? { enqueuedAt } : {}),
            ...(sourceIds.length > 0 ? { sourceIds } : {}),
            ...(firstItem.nonUser ? { nonUser: true } : {}),
        };
    }

    /**
     * Wait for messages to arrive
     */
    private waitForMessages(abortSignal?: AbortSignal): Promise<boolean> {
        return new Promise((resolve) => {
            let abortHandler: (() => void) | null = null;

            // Set up abort handler
            if (abortSignal) {
                abortHandler = () => {
                    logger.debug('[MessageQueue2] Wait aborted');
                    // Clear waiter if it's still set
                    if (this.waiter === waiterFunc) {
                        this.waiter = null;
                    }
                    resolve(false);
                };
                abortSignal.addEventListener('abort', abortHandler);
            }

            const waiterFunc = (hasMessages: boolean) => {
                // Clean up abort handler
                if (abortHandler && abortSignal) {
                    abortSignal.removeEventListener('abort', abortHandler);
                }
                resolve(hasMessages);
            };

            // Check again in case messages arrived or queue closed while setting up
            if (this.queue.length > 0) {
                if (abortHandler && abortSignal) {
                    abortSignal.removeEventListener('abort', abortHandler);
                }
                resolve(true);
                return;
            }

            if (this.closed || abortSignal?.aborted) {
                if (abortHandler && abortSignal) {
                    abortSignal.removeEventListener('abort', abortHandler);
                }
                resolve(false);
                return;
            }

            // Set the waiter
            this.waiter = waiterFunc;
            logger.debug('[MessageQueue2] Waiting for messages...');
            this.onWaitHandler?.();
        });
    }
}
