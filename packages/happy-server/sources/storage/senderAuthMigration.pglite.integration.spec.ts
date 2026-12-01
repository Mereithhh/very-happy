import { afterAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createPGlite } from './pgliteLoader';

/**
 * B-1009: the senderAuth migration on a database that already ran every
 * earlier migration and holds data. Only adds two nullable columns: no
 * default, no backfill, every existing value unchanged.
 */
const MIGRATION = '20261202120000_session_message_sender_auth';

describe('B-1009 senderAuth migration (pglite)', () => {
    const parent = join(homedir(), 'code/github/skills/tmp/sender-auth-tests');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'migrate-'));
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('migrates a main-schema database with existing rows and leaves them untouched', async () => {
        const all = join(process.cwd(), 'prisma/migrations');
        const before = join(root, 'before');
        mkdirSync(before);
        for (const entry of readdirSync(all)) if (entry !== MIGRATION) cpSync(join(all, entry), join(before, entry), { recursive: true });
        const dbDir = join(root, 'db');
        const { runMigrations } = await import('../standalone');
        await runMigrations({ pgliteDir: dbDir, migrationsDir: before });

        let pg = createPGlite(dbDir);
        await pg.exec(`
            INSERT INTO "Account" ("id", "publicKey", "updatedAt") VALUES ('acc', 'pk', now());
            INSERT INTO "Session" ("id", "tag", "accountId", "metadata", "updatedAt") VALUES ('ses', 'tag', 'acc', 'meta', now());
            INSERT INTO "SessionMessage" ("id", "sessionId", "localId", "seq", "content", "createdAt", "updatedAt")
                VALUES ('m1', 'ses', 'l1', 1, '{"t":"encrypted","c":"YQ=="}', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
                       ('m2', 'ses', NULL, 2, '{"t":"encrypted","c":"Yg=="}', '2026-11-02T00:00:00Z', '2026-11-02T00:00:00Z');
            INSERT INTO "SessionPromptQueueItem" ("id", "sessionId", "localId", "position", "content", "updatedAt")
                VALUES ('q1', 'ses', 'ql', 1, '{"t":"encrypted","c":"cQ=="}', now());
        `);
        const snapshot = async () => ({
            messages: (await pg.query(`SELECT "id", "sessionId", "localId", "seq", "content", "createdAt", "updatedAt" FROM "SessionMessage" ORDER BY "id"`)).rows,
            queue: (await pg.query(`SELECT "id", "sessionId", "localId", "position", "content", "createdAt", "updatedAt" FROM "SessionPromptQueueItem" ORDER BY "id"`)).rows,
        });
        const beforeRows = await snapshot();
        await pg.close();

        await runMigrations({ pgliteDir: dbDir, migrationsDir: all });

        pg = createPGlite(dbDir);
        expect(await snapshot()).toEqual(beforeRows);
        const columns = await pg.query<{ table_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
            `SELECT table_name, data_type, is_nullable, column_default FROM information_schema.columns
             WHERE column_name = 'senderAuth' ORDER BY table_name`);
        expect(columns.rows).toEqual([
            { table_name: 'SessionMessage', data_type: 'text', is_nullable: 'YES', column_default: null },
            { table_name: 'SessionPromptQueueItem', data_type: 'text', is_nullable: 'YES', column_default: null },
        ]);
        const values = await pg.query<{ senderAuth: string | null }>(`SELECT "senderAuth" FROM "SessionMessage" UNION ALL SELECT "senderAuth" FROM "SessionPromptQueueItem"`);
        expect(values.rows.map((row) => row.senderAuth)).toEqual([null, null, null]);
        const applied = await pg.query<{ migration_name: string }>(`SELECT migration_name FROM "_prisma_migrations" WHERE migration_name = $1`, [MIGRATION]);
        expect(applied.rows).toHaveLength(1);
        await pg.close();
    }, 120000);
});
