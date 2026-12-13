import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resumePrecheck, resumeStartsFreshConversation, sanitizeResumeModel } from './resumePrecheck';
import { buildResumeLaunch } from '@/resume/handleResumeCommand';

const fsOk = { cwdExists: () => true, conversationExists: () => true };
const uuid = '123e4567-e89b-12d3-a456-426614174000';

describe('B-265 resumePrecheck', () => {
    it('claude: needs cwd, a uuid claudeSessionId and the JSONL on disk', () => {
        expect(resumePrecheck({ path: '/p', claudeSessionId: uuid }, fsOk)).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', claudeSessionId: uuid }, { ...fsOk, cwdExists: () => false })).toMatchObject({ ok: false, reason: 'missing-cwd' });
        expect(resumePrecheck({ path: '/p' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(resumePrecheck({ path: '/p', claudeSessionId: '../etc' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(resumePrecheck({ path: '/p', claudeSessionId: uuid }, { ...fsOk, conversationExists: () => false })).toMatchObject({ ok: false, reason: 'conversation-missing' });
    });
    it('codex: thread id only; other flavors are refused', () => {
        expect(resumePrecheck({ path: '/p', flavor: 'codex', codexThreadId: 't' }, fsOk)).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', flavor: 'codex' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(resumePrecheck({ path: '/p', flavor: 'openclaw', claudeSessionId: uuid }, fsOk)).toMatchObject({ ok: false, reason: 'unsupported-flavor' });
    });
    it('agy & gemini: validate their recorded ACP session ids and cwd; without one start fresh', () => {
        expect(resumePrecheck({ path: '/p', flavor: 'agy', agySessionId: 'agy-1' }, { ...fsOk, conversationExists: () => false })).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', flavor: 'agy', agySessionId: 'agy-1' }, { ...fsOk, cwdExists: () => false })).toMatchObject({ ok: false, reason: 'missing-cwd' });
        const agyFresh = resumePrecheck({ path: '/p', flavor: 'agy' }, fsOk);
        expect(agyFresh).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(!agyFresh.ok && resumeStartsFreshConversation(agyFresh.reason)).toBe(true);

        expect(resumePrecheck({ path: '/p', flavor: 'gemini', geminiSessionId: 'gem-1' }, { ...fsOk, conversationExists: () => false })).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', flavor: 'gemini', geminiSessionId: 'gem-1' }, { ...fsOk, cwdExists: () => false })).toMatchObject({ ok: false, reason: 'missing-cwd' });
        const gemFresh = resumePrecheck({ path: '/p', flavor: 'gemini' }, fsOk);
        expect(gemFresh).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(!gemFresh.ok && resumeStartsFreshConversation(gemFresh.reason)).toBe(true);
    });
    it('B-633 / B-1020: pi (acp flavor) validates piSessionId (short id or absolute .jsonl path) before allowing auto-restart', () => {
        const piPath = '/home/ubuntu/.pi/agent/sessions/--work--/2026-12-03T05-21-24-929Z_01a23a59.jsonl';
        expect(resumePrecheck({ path: '/p', flavor: 'acp', piSessionId: 'pi-1' }, { ...fsOk, conversationExists: () => false })).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', flavor: 'acp', piSessionId: piPath }, { ...fsOk, conversationExists: () => false })).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', flavor: 'acp', piSessionId: '--evil' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(resumePrecheck({ path: '/p', flavor: 'acp', piSessionId: '/tmp/../escape.jsonl' }, fsOk)).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(resumePrecheck({ path: '/p', flavor: 'acp', piSessionId: 'pi-1' }, { ...fsOk, cwdExists: () => false })).toMatchObject({ ok: false, reason: 'missing-cwd' });
        expect(resumePrecheck({ path: '/p', flavor: 'acp' }, fsOk)).toMatchObject({ ok: false, reason: 'unsupported-flavor' });
    });
    it('B-952: dsh needs its recorded dsh session id and the cwd; without one it starts fresh', () => {
        expect(resumePrecheck({ path: '/p', flavor: 'dsh', dshSessionId: 'd-1' }, { ...fsOk, conversationExists: () => false })).toEqual({ ok: true });
        expect(resumePrecheck({ path: '/p', flavor: 'dsh', dshSessionId: 'd-1' }, { ...fsOk, cwdExists: () => false })).toMatchObject({ ok: false, reason: 'missing-cwd' });
        const never = resumePrecheck({ path: '/p', flavor: 'dsh' }, fsOk);
        expect(never).toMatchObject({ ok: false, reason: 'no-backend-id' });
        expect(!never.ok && resumeStartsFreshConversation(never.reason)).toBe(true);
    });
    it('model values are charset-limited so they cannot become another flag', () => {
        expect(sanitizeResumeModel('claude-sonnet-4-5')).toBe('claude-sonnet-4-5');
        expect(sanitizeResumeModel('opus[1m]')).toBe('opus[1m]');
        expect(sanitizeResumeModel('fable[1m]')).toBe('fable[1m]');
        expect(sanitizeResumeModel('claude-fable-5-2')).toBe('claude-fable-5-2');
        expect(sanitizeResumeModel('claude-fable-5-2[1m]')).toBe('claude-fable-5-2[1m]');
        expect(sanitizeResumeModel('claude-fable-5-1[1m]')).toBe('claude-fable-5-1[1m]');
        expect(sanitizeResumeModel('opus[2m]')).toBeNull();
        expect(sanitizeResumeModel('[1m]')).toBeNull();
        expect(sanitizeResumeModel('--dangerously-skip-permissions')).toBeNull();
        expect(sanitizeResumeModel('a b')).toBeNull();
        expect(sanitizeResumeModel(3)).toBeNull();
    });
});

describe('B-680 a never-run session resumes as a fresh conversation', () => {
    it('no-backend-id and conversation-missing start fresh; bad cwd / flavor stay fatal', () => {
        expect(resumeStartsFreshConversation('no-backend-id')).toBe(true);
        expect(resumeStartsFreshConversation('conversation-missing')).toBe(true);
        expect(resumeStartsFreshConversation('missing-cwd')).toBe(false);
        expect(resumeStartsFreshConversation('unsupported-flavor')).toBe(false);
    });
    it('the fresh launch reuses the happy session in its cwd with no --resume (claude + codex)', () => {
        const claude = buildResumeLaunch({ id: 's', active: false, metadata: { path: '/p', host: 'h' } as never }, { startedBy: 'daemon', claudeStartingMode: 'remote', freshConversation: true });
        expect(claude).toEqual({ cwd: '/p', args: ['claude', '--happy-starting-mode', 'remote', '--started-by', 'daemon'] });
        const codex = buildResumeLaunch({ id: 's', active: false, metadata: { path: '/p', host: 'h', flavor: 'codex' } as never }, { startedBy: 'daemon', freshConversation: true });
        expect(codex.args).not.toContain('--resume');
    });
    it('the daemon resume path routes precheck failures through it', () => {
        const run = readFileSync(join(__dirname, 'run.ts'), 'utf8').replace(/\/\/.*$/gm, '');
        expect(run).toContain("if (metadata.variant !== 'assistant' && resumeStartsFreshConversation(precheck.reason)) {");
    });
});
