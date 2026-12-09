import "reflect-metadata";

import { closeDatabase, db } from "./storage/db";
import { initEncrypt } from "./modules/encrypt";
import { initGithub } from "./modules/github";
import { loadFiles } from "./storage/files";
import { auth } from "./app/auth/auth";
import { activityCache } from "./app/presence/sessionCache";
import { startApi, StartApiOptions } from "./app/api/api";
import { startMetricsServer } from "./app/monitoring/metrics";
import { startDatabaseMetricsUpdater } from "./app/monitoring/metrics2";
import { startTimeout } from "./app/presence/timeout";
import { startShareLinkAccessRetention } from "./app/session/shareLinks";
import { startSessionMessageCompactor } from "./app/session/sessionMessageCompactor";
import { startAgentArtifactShareLinkAccessRetention } from "./app/agentArtifacts/agentArtifactShareLinks";
import { startModelFeedbackForwarder } from "@/app/modelFeedback/modelFeedbackStore";
import { onShutdown } from "./utils/shutdown";

export { runMigrations } from "./standalone";
export type { StartApiOptions } from "./app/api/api";

export interface StartServerOptions extends StartApiOptions {
    pgliteDir: string;
    masterSecret: string;
}

export async function startServer(opts: StartServerOptions): Promise<{ port: number; host: string }> {
    process.env.DB_PROVIDER = process.env.DB_PROVIDER || "pglite";
    process.env.PGLITE_DIR = opts.pgliteDir;
    process.env.HANDY_MASTER_SECRET = opts.masterSecret;

    try {
        await db.$connect();
        onShutdown("db", closeDatabase);
        onShutdown("activity-cache", async () => {
            activityCache.shutdown();
        });

        await initEncrypt();
        await initGithub();
        await loadFiles();
        await auth.init();

        const { port, host } = await startApi({
            port: opts.port,
            host: opts.host,
            staticDir: opts.staticDir,
            injectHtmlConfig: opts.injectHtmlConfig,
            brandAssetsDir: opts.brandAssetsDir,
        });
        await startMetricsServer();
        startDatabaseMetricsUpdater();
        startTimeout();
        startShareLinkAccessRetention();
        startAgentArtifactShareLinkAccessRetention();
        const stopModelFeedbackForwarder = startModelFeedbackForwarder();
        onShutdown('model-feedback-forwarder', async () => stopModelFeedbackForwarder());
        const stopMessageCompactor = startSessionMessageCompactor();
        onShutdown('message-compactor', async () => stopMessageCompactor());

        return { port, host };
    } catch (startupError) {
        try {
            await closeDatabase();
        } catch (cleanupError) {
            throw new AggregateError([startupError, cleanupError], "Server startup and database cleanup both failed");
        }
        throw startupError;
    }
}
