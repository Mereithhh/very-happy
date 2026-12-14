import { Server, Socket } from "socket.io";
import { log } from "@/utils/log";
import { GitHubProfile } from "@/app/api/types";
import { AccountProfile } from "@/types";
import { getPublicUrl } from "@/storage/files";
import type { SessionMessageContent } from "@slopus/happy-wire";

// === CONNECTION TYPES ===

export interface SessionScopedConnection {
    connectionType: 'session-scoped';
    socket: Socket;
    userId: string;
    sessionId: string;
    happyClient?: string;
}

export interface UserScopedConnection {
    connectionType: 'user-scoped';
    socket: Socket;
    userId: string;
    happyClient?: string;
}

export interface MachineScopedConnection {
    connectionType: 'machine-scoped';
    socket: Socket;
    userId: string;
    machineId: string;
    happyClient?: string;
}

export type ClientConnection = SessionScopedConnection | UserScopedConnection | MachineScopedConnection;

// === RECIPIENT FILTER TYPES ===

export type RecipientFilter =
    | { type: 'all-interested-in-session'; sessionId: string }
    | { type: 'user-scoped-only' }
    | { type: 'machine-scoped-only'; machineId: string }  // For update-machine: sends to user-scoped + only the specific machine
    | { type: 'all-user-authenticated-connections' };

// === UPDATE EVENT TYPES (Persistent) ===

export type UpdateEvent = {
    type: 'new-message';
    sessionId: string;
    message: {
        id: string;
        seq: number;
        content: SessionMessageContent;
        localId: string | null;
        createdAt: number;
        updatedAt: number;
    }
} | {
    type: 'new-session';
    sessionId: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    agentState: string | null;
    agentStateVersion: number;
    dataEncryptionKey: string | null;
    active: boolean;
    activeAt: number;
    createdAt: number;
    updatedAt: number;
} | {
    type: 'update-session';
    sessionId: string;
    metadata?: {
        value: string | null;
        version: number;
    } | null | undefined;
    agentState?: {
        value: string | null;
        version: number;
    } | null | undefined;
} | {
    type: 'update-account';
    userId: string;
    settings?: {
        value: string | null;
        version: number;
    } | null | undefined;
    github?: GitHubProfile | null | undefined;
} | {
    type: 'new-machine';
    machineId: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    daemonState: string | null;
    daemonStateVersion: number;
    dataEncryptionKey: string | null;
    active: boolean;
    activeAt: number;
    createdAt: number;
    updatedAt: number;
} | {
    type: 'update-machine';
    machineId: string;
    metadata?: {
        value: string;
        version: number;
    };
    daemonState?: {
        value: string;
        version: number;
    };
    activeAt?: number;
} | {
    type: 'delete-machine';
    machineId: string;
} | {
    type: 'new-artifact';
    artifactId: string;
    seq: number;
    header: string;
    headerVersion: number;
    body: string;
    bodyVersion: number;
    dataEncryptionKey: string | null;
    createdAt: number;
    updatedAt: number;
} | {
    type: 'update-artifact';
    artifactId: string;
    header?: {
        value: string;
        version: number;
    };
    body?: {
        value: string;
        version: number;
    };
} | {
    type: 'delete-artifact';
    artifactId: string;
} | {
    type: 'delete-session';
    sessionId: string;
} | {
    type: 'relationship-updated';
    uid: string;
    status: 'none' | 'requested' | 'pending' | 'friend' | 'rejected';
    timestamp: number;
} | {
    type: 'new-feed-post';
    id: string;
    body: any;
    cursor: string;
    createdAt: number;
} | {
    /** B-509: full snapshot of a session's server-side prompt queue after a mutation. */
    type: 'prompt-queue';
    sessionId: string;
    items: unknown[];
} | {
    /** B-766: full snapshot of one briefing-board item after a mutation. */
    type: 'attention-item';
    item: unknown;
} | {
    type: 'issue';
    issue: unknown;
} | {
    type: 'issue-comment';
    comment: unknown;
} | {
    type: 'issue-run';
    run: unknown;
} | {
    type: 'kv-batch-update';
    changes: Array<{
        key: string;
        value: string | null; // null indicates deletion
        version: number; // -1 for deleted keys
    }>;
} | {
    /** B-994 Artifacts v2 (app/agentArtifacts/agentArtifactEvents.ts): create, publish, rename. */
    type: 'agent-artifact';
    artifact: unknown;
    version?: unknown;
} | {
    type: 'agent-artifact-delete';
    artifactId: string;
} | {
    type: 'agent-artifact-share-link';
    link: unknown;
};

// === EPHEMERAL EVENT TYPES (Transient) ===

/** B-619 session sharing — delivered to the grantee (share / revoked) or the owner (updated). */
export type SessionShareUpdateEvent = {
    type: 'session-share';
    invite: unknown;
} | {
    type: 'session-share-updated';
    sessionId: string;
    grantId: string;
    role: 'viewer' | 'driver';
    /** B-867; absent from older servers. */
    operate?: boolean;
    status: 'pending' | 'active' | 'revoked';
} | {
    type: 'session-share-revoked';
    sessionId: string;
    grantId: string | null;
};

export type EphemeralEvent = {
    type: 'activity';
    id: string;
    active: boolean;
    activeAt: number;
    thinking?: boolean;
    /** B-507: in-flight background tasks as the wrapper reported them; absent when it reported none / cannot. */
    backgroundTasks?: number;
} | {
    type: 'machine-activity';
    id: string;
    active: boolean;
    activeAt: number;
} | {
    type: 'usage';
    id: string;
    key: string;
    tokens: Record<string, number>;
    cost: Record<string, number>;
    timestamp: number;
} | {
    type: 'machine-status';
    machineId: string;
    online: boolean;
    timestamp: number;
} | {
    type: 'session-event';
    sessionId: string;
    kind: 'done' | 'permission' | 'question' | 'attention';
    title: string;
    body: string;
    /** B-510: in-app target for an `attention` event (panel deep link); additive. */
    url?: string;
    timestamp: number;
} | {
    /** B-1034: real-time org room message or dispatch status update for room members. */
    type: 'org-room-event';
    orgId: string;
    orgSlug?: string;
    roomId: string;
    roomName?: string;
    kind: 'message' | 'message_updated' | 'dispatch' | 'participant' | 'reaction' | 'read' | 'pin';
    payload: unknown;
    timestamp: number;
} | {
    /** B-1034: wakeup signal for a daemon hosting an OrgAgent with a queued room dispatch. */
    type: 'org-room-dispatch';
    dispatchId: string;
    roomId: string;
    agentId: string;
    machineId: string;
    timestamp: number;
} | {
    /** B-1040: cancel signal for a daemon running an OrgRoom dispatch. */
    type: 'org-room-dispatch-cancel';
    dispatchId: string;
    roomId: string;
    agentId: string;
    machineId: string;
    sessionId?: string | null;
    timestamp: number;
} | {
    /** B-1041: wake target machine daemon for a direct cross-session Bot Handoff. */
    type: 'org-handoff-dispatch';
    handoffId: string;
    orgId: string;
    agentId: string;
    machineId: string;
    timestamp: number;
} | {
    /** B-1041: live handoff approval/progress/completion event for caller & owner. */
    type: 'org-handoff-event';
    orgId: string;
    orgSlug?: string;
    notify?: boolean;
    handoffId: string;
    status: string;
    fromSessionId?: string | null;
    resultSessionId?: string | null;
    resultSummary?: string | null;
    agentHandle?: string;
    timestamp: number;
};

// === EVENT PAYLOAD TYPES ===

export interface UpdatePayload {
    id: string;
    seq: number;
    body: {
        t: UpdateEvent['type'] | SessionShareUpdateEvent['type'];
        [key: string]: any;
    };
    createdAt: number;
}

export interface EphemeralPayload {
    type: EphemeralEvent['type'];
    [key: string]: any;
}

// === EVENT ROUTER CLASS ===

/** B-718: all machine-scoped sockets (relay-wide announcements). */
export const MACHINES_ROOM = 'machines';

class EventRouter {
    private io!: Server;
    /** B-619: mirrors session-scoped traffic to the session's grantees (installed by sessionShares). */
    private sessionFanout: { update: (sessionId: string, payload: UpdatePayload) => void; ephemeral: (sessionId: string, payload: EphemeralPayload) => void } | null = null;

    // === INITIALIZATION ===

    init(io: Server): void {
        this.io = io;
    }

    setSessionFanout(fanout: { update: (sessionId: string, payload: UpdatePayload) => void; ephemeral: (sessionId: string, payload: EphemeralPayload) => void } | null): void {
        this.sessionFanout = fanout;
    }

    /** Raw emit to explicit rooms (B-619 grantee fan-out). Rooms belong to OTHER users, so no filter helper applies. */
    emitToRooms(rooms: string[], eventName: 'update' | 'ephemeral', payload: any): void {
        if (rooms.length === 0) return;
        this.io.to(rooms).emit(eventName, payload);
    }

    // === CONNECTION MANAGEMENT (via Socket.IO rooms) ===

    addConnection(userId: string, connection: ClientConnection): void {
        const socket = connection.socket;
        socket.join(`user:${userId}`);

        switch (connection.connectionType) {
            case 'user-scoped':
                socket.join(`user:${userId}:user-scoped`);
                break;
            case 'session-scoped':
                socket.join(`user:${userId}:session:${connection.sessionId}`);
                break;
            case 'machine-scoped':
                // B-718: every daemon, across accounts — for relay-wide policy announcements only.
                socket.join(MACHINES_ROOM);
                socket.join(`user:${userId}:machine-scoped`);
                socket.join(`user:${userId}:machine:${connection.machineId}`);
                break;
        }
    }

    /**
     * B-718: the promoted CLI changed. Carries no account data — only the
     * version every daemon could read from the public `/v1/version/cli`.
     */
    emitCliUpdatePolicy(payload: { autoUpdateVersion: string }): void {
        this.io.to(MACHINES_ROOM).emit('cli-update-policy', payload);
    }

    removeConnection(userId: string, connection: ClientConnection): void {
        // Socket.IO automatically removes sockets from all rooms on disconnect
    }

    /**
     * A server-owned lifecycle command. The durable DB transition happens
     * before this method is called; delivery is only an acceleration path.
     * Daemons stop locally tracked processes, while the session socket exits
     * itself. Disconnecting the session room prevents an already-running
     * client from submitting more heartbeats after the archive commit.
     */
    emitSessionArchived(userId: string, sessionId: string): void {
        const payload = { sessionId };
        this.io.to(`user:${userId}:session:${sessionId}`).emit('session-archive', payload);
        this.io.to(`user:${userId}:machine-scoped`).emit('session-archive', payload);
        this.io.in(`user:${userId}:session:${sessionId}`).disconnectSockets(true);
    }

    // === EVENT EMISSION METHODS ===

    emitUpdate(params: {
        userId: string;
        payload: UpdatePayload;
        recipientFilter?: RecipientFilter;
        skipSenderConnection?: ClientConnection;
    }): void {
        this.emit({
            userId: params.userId,
            eventName: 'update',
            payload: params.payload,
            recipientFilter: params.recipientFilter || { type: 'all-user-authenticated-connections' },
            skipSenderConnection: params.skipSenderConnection
        });
        if (this.sessionFanout && params.recipientFilter?.type === 'all-interested-in-session') {
            this.sessionFanout.update(params.recipientFilter.sessionId, params.payload);
        }
    }

    emitEphemeral(params: {
        userId: string;
        payload: EphemeralPayload;
        recipientFilter?: RecipientFilter;
        skipSenderConnection?: ClientConnection;
    }): void {
        this.emit({
            userId: params.userId,
            eventName: 'ephemeral',
            payload: params.payload,
            recipientFilter: params.recipientFilter || { type: 'all-user-authenticated-connections' },
            skipSenderConnection: params.skipSenderConnection
        });
        // Session liveness (activity / usage) is user-scoped on the owner side; a grantee's
        // transcript would otherwise never show "thinking" or "online".
        if (this.sessionFanout && (params.payload.type === 'activity' || params.payload.type === 'usage') && typeof params.payload.id === 'string') {
            this.sessionFanout.ephemeral(params.payload.id, params.payload);
        }
    }

    // === PRESENCE QUERIES ===

    /**
     * Returns true if the user has any non-machine socket that hasn't
     * reported `app-state: background`.  Old clients that never send
     * `app-state` are treated as active (connected = present).
     *
     * Uses fetchSockets() which works cross-replica via Redis streams adapter.
     */
    async hasActiveNonMachineSocket(userId: string): Promise<boolean> {
        const sockets = await this.io.in(`user:${userId}`).fetchSockets();
        return sockets.some(s => {
            if (s.data.clientType === 'machine-scoped') return false;
            // No app-state yet → old client or just connected; assume active
            const appState = s.data.appState as string | undefined;
            return appState !== 'background';
        });
    }

    // === PRIVATE ROUTING LOGIC ===

    private getRoomsForFilter(userId: string, filter: RecipientFilter): string[] {
        switch (filter.type) {
            case 'all-user-authenticated-connections':
                return [`user:${userId}`];
            case 'user-scoped-only':
                return [`user:${userId}:user-scoped`];
            case 'all-interested-in-session':
                // Union: session watchers + user-scoped (Socket.IO deduplicates)
                return [`user:${userId}:session:${filter.sessionId}`, `user:${userId}:user-scoped`];
            case 'machine-scoped-only':
                // Union: specific machine + user-scoped
                return [`user:${userId}:machine:${filter.machineId}`, `user:${userId}:user-scoped`];
        }
    }

    private emit(params: {
        userId: string;
        eventName: 'update' | 'ephemeral';
        payload: any;
        recipientFilter: RecipientFilter;
        skipSenderConnection?: ClientConnection;
    }): void {
        const rooms = this.getRoomsForFilter(params.userId, params.recipientFilter);

        if (params.skipSenderConnection) {
            params.skipSenderConnection.socket.broadcast.to(rooms).emit(params.eventName, params.payload);
        } else {
            this.io.to(rooms).emit(params.eventName, params.payload);
        }
    }
}

export const eventRouter = new EventRouter();

// === EVENT BUILDER FUNCTIONS ===

export function buildNewSessionUpdate(session: {
    id: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    agentState: string | null;
    agentStateVersion: number;
    dataEncryptionKey: Uint8Array | null;
    active: boolean;
    lastActiveAt: Date;
    createdAt: Date;
    updatedAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-session',
            id: session.id,
            seq: session.seq,
            metadata: session.metadata,
            metadataVersion: session.metadataVersion,
            agentState: session.agentState,
            agentStateVersion: session.agentStateVersion,
            dataEncryptionKey: session.dataEncryptionKey ? Buffer.from(session.dataEncryptionKey).toString('base64') : null,
            active: session.active,
            activeAt: session.lastActiveAt.getTime(),
            createdAt: session.createdAt.getTime(),
            updatedAt: session.updatedAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildNewMessageUpdate(message: {
    id: string;
    seq: number;
    content: SessionMessageContent;
    localId: string | null;
    createdAt: Date;
    updatedAt: Date;
}, sessionId: string, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-message',
            sid: sessionId,
            message: {
                id: message.id,
                seq: message.seq,
                content: message.content,
                localId: message.localId,
                createdAt: message.createdAt.getTime(),
                updatedAt: message.updatedAt.getTime()
            }
        },
        createdAt: Date.now()
    };
}

export function buildUpdateSessionUpdate(sessionId: string, updateSeq: number, updateId: string, metadata?: { value: string; version: number }, agentState?: { value: string | null; version: number }): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-session',
            id: sessionId,
            metadata,
            agentState
        },
        createdAt: Date.now()
    };
}

/** B-265: the archive / unarchive transition as a user-level update — the
 *  only channel through which other tabs and devices learn `archivedAt`
 *  without a full refetch. Carries no metadata / agentState on purpose (old
 *  web handlers fall back to the current session for both). */
export function buildSessionArchivedAtUpdate(sessionId: string, updateSeq: number, updateId: string, archivedAt: number | null): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-session',
            id: sessionId,
            archivedAt,
        },
        createdAt: Date.now()
    };
}

/** B-942: the running count of oversize messages the server skipped for this session
 *  (v3SessionRoutes). Same shape as the archivedAt update: old web handlers ignore it. */
export function buildSessionOversizeSkippedUpdate(sessionId: string, updateSeq: number, updateId: string, oversizeSkipped: number): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-session',
            id: sessionId,
            oversizeSkipped,
        },
        createdAt: Date.now()
    };
}

export function buildDeleteSessionUpdate(sessionId: string, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'delete-session',
            sid: sessionId
        },
        createdAt: Date.now()
    };
}

export function buildUpdateAccountUpdate(userId: string, profile: Partial<AccountProfile>, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-account',
            id: userId,
            ...profile,
            avatar: profile.avatar ? { ...profile.avatar, url: getPublicUrl(profile.avatar.path) } : undefined
        },
        createdAt: Date.now()
    };
}

export function buildNewMachineUpdate(machine: {
    id: string;
    seq: number;
    metadata: string;
    metadataVersion: number;
    daemonState: string | null;
    daemonStateVersion: number;
    dataEncryptionKey: Uint8Array | null;
    active: boolean;
    lastActiveAt: Date;
    createdAt: Date;
    updatedAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-machine',
            machineId: machine.id,
            seq: machine.seq,
            metadata: machine.metadata,
            metadataVersion: machine.metadataVersion,
            daemonState: machine.daemonState,
            daemonStateVersion: machine.daemonStateVersion,
            dataEncryptionKey: machine.dataEncryptionKey ? Buffer.from(machine.dataEncryptionKey).toString('base64') : null,
            active: machine.active,
            activeAt: machine.lastActiveAt.getTime(),
            createdAt: machine.createdAt.getTime(),
            updatedAt: machine.updatedAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildUpdateMachineUpdate(machineId: string, updateSeq: number, updateId: string, metadata?: { value: string; version: number }, daemonState?: { value: string; version: number }): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-machine',
            machineId,
            metadata,
            daemonState
        },
        createdAt: Date.now()
    };
}

export function buildDeleteMachineUpdate(machineId: string, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'delete-machine',
            machineId
        },
        createdAt: Date.now()
    };
}

export function buildSessionActivityEphemeral(sessionId: string, active: boolean, activeAt: number, thinking?: boolean, backgroundTasks?: number): EphemeralPayload {
    return {
        type: 'activity',
        id: sessionId,
        active,
        activeAt,
        thinking: thinking || false,
        // B-507: only when the wrapper sent it — an inactive broadcast
        // (session-end / archive / timeout) never carries it, which is what
        // lets the web zero its count on those.
        ...(backgroundTasks !== undefined ? { backgroundTasks } : {}),
    };
}

export function buildMachineActivityEphemeral(machineId: string, active: boolean, activeAt: number): EphemeralPayload {
    return {
        type: 'machine-activity',
        id: machineId,
        active,
        activeAt
    };
}

export function buildUsageEphemeral(sessionId: string, key: string, tokens: Record<string, number>, cost: Record<string, number>): EphemeralPayload {
    return {
        type: 'usage',
        id: sessionId,
        key,
        tokens,
        cost,
        timestamp: Date.now()
    };
}

export function buildMachineStatusEphemeral(machineId: string, online: boolean): EphemeralPayload {
    return {
        type: 'machine-status',
        machineId,
        online,
        timestamp: Date.now()
    };
}

/**
 * Session-level lifecycle event (Claude finished, needs permission, asks question).
 * Emitted alongside the mobile push so other clients (e.g. web) can surface a
 * tab-title counter or inline indicator without parsing every encrypted message.
 */
export function buildSessionEventEphemeral(sessionId: string, kind: 'done' | 'permission' | 'question' | 'attention', title: string, body: string, url?: string): EphemeralPayload {
    return {
        type: 'session-event',
        sessionId,
        kind,
        title,
        body,
        ...(url ? { url } : {}),
        timestamp: Date.now()
    };
}

export function buildNewArtifactUpdate(artifact: {
    id: string;
    seq: number;
    header: Uint8Array;
    headerVersion: number;
    body: Uint8Array;
    bodyVersion: number;
    dataEncryptionKey: Uint8Array;
    createdAt: Date;
    updatedAt: Date;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-artifact',
            artifactId: artifact.id,
            seq: artifact.seq,
            header: Buffer.from(artifact.header).toString('base64'),
            headerVersion: artifact.headerVersion,
            body: Buffer.from(artifact.body).toString('base64'),
            bodyVersion: artifact.bodyVersion,
            dataEncryptionKey: Buffer.from(artifact.dataEncryptionKey).toString('base64'),
            createdAt: artifact.createdAt.getTime(),
            updatedAt: artifact.updatedAt.getTime()
        },
        createdAt: Date.now()
    };
}

export function buildUpdateArtifactUpdate(artifactId: string, updateSeq: number, updateId: string, header?: { value: string; version: number }, body?: { value: string; version: number }): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'update-artifact',
            artifactId,
            header,
            body
        },
        createdAt: Date.now()
    };
}

export function buildDeleteArtifactUpdate(artifactId: string, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'delete-artifact',
            artifactId
        },
        createdAt: Date.now()
    };
}

export function buildRelationshipUpdatedEvent(
    data: {
        /** The recipient (whose row changed). Web V2 reads fromUserId/toUserId/action. */
        fromUserId: string;
        toUserId: string;
        status: 'none' | 'requested' | 'pending' | 'friend' | 'rejected';
        action?: 'created' | 'updated' | 'deleted';
        timestamp: number;
    },
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'relationship-updated',
            action: 'updated',
            ...data
        },
        createdAt: Date.now()
    };
}

export function buildNewFeedPostUpdate(feedItem: {
    id: string;
    body: any;
    cursor: string;
    createdAt: number;
}, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'new-feed-post',
            id: feedItem.id,
            body: feedItem.body,
            cursor: feedItem.cursor,
            createdAt: feedItem.createdAt
        },
        createdAt: Date.now()
    };
}

export function buildPromptQueueUpdate(sessionId: string, items: unknown[], updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'prompt-queue',
            sid: sessionId,
            items
        },
        createdAt: Date.now()
    };
}

export function buildAttentionItemUpdate(item: unknown, updateSeq: number, updateId: string): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'attention-item',
            item
        },
        createdAt: Date.now()
    };
}

/** B-872 Issues: account-level full snapshots (`issue` / `issue-comment` / `issue-run`); clients keep the highest version per id. */
export function buildIssueUpdate(issue: unknown, updateSeq: number, updateId: string): UpdatePayload {
    return { id: updateId, seq: updateSeq, body: { t: 'issue', issue }, createdAt: Date.now() };
}

export function buildIssueCommentUpdate(comment: unknown, updateSeq: number, updateId: string): UpdatePayload {
    return { id: updateId, seq: updateSeq, body: { t: 'issue-comment', comment }, createdAt: Date.now() };
}

export function buildIssueRunUpdate(run: unknown, updateSeq: number, updateId: string): UpdatePayload {
    return { id: updateId, seq: updateSeq, body: { t: 'issue-run', run }, createdAt: Date.now() };
}

export function buildKVBatchUpdateUpdate(
    changes: Array<{ key: string; value: string | null; version: number }>,
    updateSeq: number,
    updateId: string
): UpdatePayload {
    return {
        id: updateId,
        seq: updateSeq,
        body: {
            t: 'kv-batch-update',
            changes
        },
        createdAt: Date.now()
    };
}
