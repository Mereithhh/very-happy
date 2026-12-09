import { startApi } from "@/app/api/api";
import { log } from "@/utils/log";
import { awaitShutdown, onShutdown } from "@/utils/shutdown";
import { closeDatabase, db } from './storage/db';
import { startTimeout } from "./app/presence/timeout";
import { startShareLinkAccessRetention } from "@/app/session/shareLinks";
import { startSessionMessageCompactor } from "@/app/session/sessionMessageCompactor";
import { startAgentArtifactShareLinkAccessRetention } from "@/app/agentArtifacts/agentArtifactShareLinks";
import { startModelFeedbackForwarder } from "@/app/modelFeedback/modelFeedbackStore";
import { startMetricsServer } from "@/app/monitoring/metrics";
import { activityCache } from "@/app/presence/sessionCache";
import { auth } from "./app/auth/auth";
import { startDatabaseMetricsUpdater } from "@/app/monitoring/metrics2";
import { initEncrypt } from "./modules/encrypt";
import { initGithub } from "./modules/github";
import { loadFiles } from "./storage/files";

async function main() {
    try {
        // Storage
        await db.$connect();
        onShutdown('db', closeDatabase);
        onShutdown('activity-cache', async () => {
            activityCache.shutdown();
        });
        if (process.env.REDIS_URL) {
            const { Redis } = await import('ioredis');
            const redis = new Redis(process.env.REDIS_URL);
            await redis.ping();
        }

        // Initialize auth module
        await initEncrypt();
        await initGithub();
        await loadFiles();
        await auth.init();

        //
        // Start
        //

        await startApi();
        await startMetricsServer();
        startDatabaseMetricsUpdater();
        startTimeout();
        startShareLinkAccessRetention();
        startAgentArtifactShareLinkAccessRetention();
        const stopModelFeedbackForwarder = startModelFeedbackForwarder();
        onShutdown('model-feedback-forwarder', async () => stopModelFeedbackForwarder());
        const stopMessageCompactor = startSessionMessageCompactor();
        onShutdown('message-compactor', async () => stopMessageCompactor());
    } catch (startupError) {
        try {
            await closeDatabase();
        } catch (cleanupError) {
            throw new AggregateError([startupError, cleanupError], 'Server startup and database cleanup both failed');
        }
        throw startupError;
    }

    //
    // Ready
    //

    log('Ready');
    await awaitShutdown();
    log('Shutting down...');
}

// Process-level error handling
process.on('uncaughtException', (error) => {
    log({
        module: 'process-error',
        level: 'error',
        error,
    }, 'Uncaught exception');
    process.exit(1);
});

process.on('unhandledRejection', (reason) => {
    log({
        module: 'process-error',
        level: 'error',
        error: reason,
    }, 'Unhandled rejection');
    process.exit(1);
});

process.on('warning', (warning) => {
    log({
        module: 'process-warning',
        level: 'warn',
        error: warning,
    }, 'Process warning');
});

// Log when the process is about to exit
process.on('exit', (code) => {
    if (code !== 0) {
        log({
            module: 'process-exit',
            level: 'error',
            exitCode: code
        }, `Process exiting with code: ${code}`);
    } else {
        log({
            module: 'process-exit',
            level: 'info',
            exitCode: code
        }, 'Process exiting normally');
    }
});

main().catch((e) => {
    log({ module: 'startup', level: 'error', error: e }, 'Server startup failed');
    process.exit(1);
}).then(() => {
    process.exit(0);
});
