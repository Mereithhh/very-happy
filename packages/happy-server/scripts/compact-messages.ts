/**
 * B-1032: operational CLI to compact (or uncompact) SessionMessage history into
 * compressed SessionMessageChunk BYTEA rows.
 *
 * Defaults to --dry-run (read-only preview). Pass --apply to mutate.
 *
 * Examples:
 *   tsx scripts/compact-messages.ts --session <sid>                 # dry-run one session
 *   tsx scripts/compact-messages.ts --session <sid> --apply         # compact one session
 *   tsx scripts/compact-messages.ts --account <aid> --apply         # compact one account
 *   tsx scripts/compact-messages.ts --limit-sessions 50 --limit-chunks 500 --apply
 *   tsx scripts/compact-messages.ts --uncompact --session <sid> --apply
 */
import { initEncrypt } from '@/modules/encrypt';
import { closeDatabase, db } from '@/storage/db';
import {
    DEFAULT_ACTIVE_HOT_TAIL,
    DEFAULT_CHUNK_SIZE,
    DEFAULT_PER_ACCOUNT_THROTTLE_MS,
    DEFAULT_THROTTLE_MS,
    runCompactionPass,
    uncompactSession,
} from '@/app/session/sessionMessageCompactor';

function parseArgs(argv: string[]) {
    const args = {
        apply: false,
        uncompact: false,
        sessionId: undefined as string | undefined,
        accountId: undefined as string | undefined,
        limitSessions: 100,
        limitChunks: 500,
        throttleMs: DEFAULT_THROTTLE_MS,
        perAccountThrottleMs: DEFAULT_PER_ACCOUNT_THROTTLE_MS,
        chunkSize: DEFAULT_CHUNK_SIZE,
        activeHotTail: DEFAULT_ACTIVE_HOT_TAIL,
        archivedMinAgeHours: 24,
    };

    for (let i = 0; i < argv.length; i += 1) {
        const flag = argv[i];
        const next = () => {
            const val = argv[++i];
            if (val === undefined) throw new Error(`Missing value for ${flag}`);
            return val;
        };
        switch (flag) {
            case '--apply': args.apply = true; break;
            case '--dry-run': args.apply = false; break;
            case '--uncompact': args.uncompact = true; break;
            case '--session': args.sessionId = next(); break;
            case '--account': args.accountId = next(); break;
            case '--limit-sessions': args.limitSessions = Number.parseInt(next(), 10); break;
            case '--limit-chunks': args.limitChunks = Number.parseInt(next(), 10); break;
            case '--throttle-ms': args.throttleMs = Number.parseInt(next(), 10); break;
            case '--per-account-throttle-ms': args.perAccountThrottleMs = Number.parseInt(next(), 10); break;
            case '--chunk-size': args.chunkSize = Number.parseInt(next(), 10); break;
            case '--active-hot-tail': args.activeHotTail = Number.parseInt(next(), 10); break;
            case '--archived-min-age-hours': args.archivedMinAgeHours = Number.parseFloat(next()); break;
            case '-h':
            case '--help':
                console.log([
                    'Usage: tsx scripts/compact-messages.ts [options]',
                    '  --dry-run (default) | --apply',
                    '  --session <id> | --account <id>',
                    '  --limit-sessions <N> (default 100)',
                    '  --limit-chunks <N> (default 500)',
                    '  --throttle-ms <N> (default 50)',
                    '  --per-account-throttle-ms <N> (default 800)',
                    '  --chunk-size <N> (default 100)',
                    '  --active-hot-tail <N> (default 500)',
                    '  --archived-min-age-hours <H> (default 24)',
                    '  --uncompact --session <id> --apply',
                ].join('\n'));
                process.exit(0);
            default:
                throw new Error(`Unknown flag: ${flag}`);
        }
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    await db.$connect();
    await initEncrypt();

    try {
        if (args.uncompact) {
            if (!args.sessionId) throw new Error('--uncompact requires --session <id>');
            if (!args.apply) {
                const chunks = await db.sessionMessageChunk.aggregate({
                    where: { sessionId: args.sessionId },
                    _count: { id: true },
                    _sum: { messageCount: true },
                });
                console.log(JSON.stringify({
                    mode: 'dry-run-uncompact',
                    sessionId: args.sessionId,
                    chunks: chunks._count.id,
                    messages: chunks._sum.messageCount ?? 0,
                }, null, 2));
                return;
            }
            const res = await uncompactSession(args.sessionId);
            console.log(JSON.stringify({ mode: 'uncompact', sessionId: args.sessionId, ...res }, null, 2));
            return;
        }

        const res = await runCompactionPass({
            dryRun: !args.apply,
            sessionId: args.sessionId,
            accountId: args.accountId,
            limitSessions: args.limitSessions,
            limitChunks: args.limitChunks,
            throttleMs: args.throttleMs,
            perAccountThrottleMs: args.perAccountThrottleMs,
            policy: {
                chunkSize: args.chunkSize,
                activeHotTail: args.activeHotTail,
                archivedMinAgeMs: args.archivedMinAgeHours * 60 * 60_000,
            },
            onProgress: (s) => {
                const pct = s.rawCipherBytes > 0
                    ? ((1 - s.compressedPayloadBytes / s.rawCipherBytes) * 100).toFixed(1)
                    : '0.0';
                console.log(
                    `[session ${s.sessionId}] chunks=${s.chunksCreated} msgs=${s.messagesCompacted} ` +
                    `${s.rawCipherBytes}B -> ${s.compressedPayloadBytes}B (-${pct}%)`,
                );
            },
        });

        const savedPct = res.rawCipherBytes > 0
            ? Number(((1 - res.compressedPayloadBytes / res.rawCipherBytes) * 100).toFixed(1))
            : 0;
        console.log(JSON.stringify({ ...res, savedPct }, null, 2));
    } finally {
        await closeDatabase();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
