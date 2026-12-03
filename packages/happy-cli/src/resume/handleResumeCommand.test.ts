import { describe, expect, it } from 'vitest';

import { buildResumeLaunch, formatResumeHelp, parseResumeCommandArgs } from './handleResumeCommand';

describe('parseResumeCommandArgs', () => {
    it('parses the happy session id', () => {
        expect(parseResumeCommandArgs(['cmmij8olq00dp5jcxr3wtbpau'])).toEqual({
            showHelp: false,
            sessionId: 'cmmij8olq00dp5jcxr3wtbpau',
        });
    });

    it('recognizes help flags', () => {
        expect(parseResumeCommandArgs(['--help'])).toEqual({
            showHelp: true,
            sessionId: '',
        });
    });

    it('rejects missing session ids', () => {
        expect(() => parseResumeCommandArgs([])).toThrow(
            'Happy session ID is required: very-happy resume <session-id>',
        );
    });
});

describe('buildResumeLaunch', () => {
    it('builds a Codex resume command', () => {
        expect(buildResumeLaunch({
            id: 'session-1',
            active: false,
            metadata: {
                path: '/tmp/p1-control-flow',
                flavor: 'codex',
                codexThreadId: '019ccca5-726b-7c61-b914-16de27dfab6e',
                host: 'localhost',
                homeDir: '/tmp',
                happyHomeDir: '/tmp/.happy',
                happyLibDir: '/tmp/happy',
                happyToolsDir: '/tmp/happy/tools',
            },
        })).toEqual({
            cwd: '/tmp/p1-control-flow',
            args: ['codex', '--resume', '019ccca5-726b-7c61-b914-16de27dfab6e'],
        });
    });

    it('builds a Claude resume command', () => {
        expect(buildResumeLaunch({
            id: 'session-2',
            active: false,
            metadata: {
                path: '/tmp/repo',
                flavor: 'claude',
                claudeSessionId: '93a9705e-bc6a-406d-8dce-8acc014dedbd',
                host: 'localhost',
                homeDir: '/tmp',
                happyHomeDir: '/tmp/.happy',
                happyLibDir: '/tmp/happy',
                happyToolsDir: '/tmp/happy/tools',
            },
        })).toEqual({
            cwd: '/tmp/repo',
            args: ['claude', '--resume', '93a9705e-bc6a-406d-8dce-8acc014dedbd'],
        });
    });

    it('freshConversation drops --resume and does not need the recorded id (transcript gone)', () => {
        // Claude: no --resume, no claudeSessionId required.
        expect(buildResumeLaunch({
            id: 'session-4',
            active: false,
            metadata: {
                path: '/tmp/repo', flavor: 'claude',
                host: 'localhost', homeDir: '/tmp', happyHomeDir: '/tmp/.happy', happyLibDir: '/tmp/happy', happyToolsDir: '/tmp/happy/tools',
            },
        }, { startedBy: 'daemon', claudeStartingMode: 'remote', freshConversation: true })).toEqual({
            cwd: '/tmp/repo',
            args: ['claude', '--happy-starting-mode', 'remote', '--started-by', 'daemon'],
        });
        // Codex: same — fresh thread, no --resume.
        expect(buildResumeLaunch({
            id: 'session-5',
            active: false,
            metadata: {
                path: '/tmp/p', flavor: 'codex',
                host: 'localhost', homeDir: '/tmp', happyHomeDir: '/tmp/.happy', happyLibDir: '/tmp/happy', happyToolsDir: '/tmp/happy/tools',
            },
        }, { startedBy: 'daemon', freshConversation: true })).toEqual({
            cwd: '/tmp/p',
            args: ['codex', '--started-by', 'daemon'],
        });
    });

    it('B-952: builds a dsh resume command from the recorded dsh session id (fresh or never-run: none)', () => {
        const session = { id: 'session-dsh', active: false, metadata: { path: '/tmp/repo', flavor: 'dsh', dshSessionId: 'd-1', host: 'h', homeDir: '/h', happyHomeDir: '/h/.happy', happyLibDir: '/l', happyToolsDir: '/t' } } as any;
        expect(buildResumeLaunch(session, { startedBy: 'daemon' })).toEqual({ cwd: '/tmp/repo', args: ['dsh', '--started-by', 'daemon', '--resume', 'd-1'] });
        expect(buildResumeLaunch(session, { startedBy: 'daemon', freshConversation: true }).args).toEqual(['dsh', '--started-by', 'daemon']);
        expect(buildResumeLaunch({ ...session, metadata: { ...session.metadata, dshSessionId: undefined } }, { startedBy: 'daemon' }).args).toEqual(['dsh', '--started-by', 'daemon']);
    });

    it('B-633: builds a pi resume command from the recorded pi session id (fresh: none)', () => {
        const session = {
            id: 'session-pi',
            active: false,
            metadata: {
                path: '/tmp/repo', flavor: 'acp', piSessionId: 'pi-sess-1',
                host: 'localhost', homeDir: '/tmp', happyHomeDir: '/tmp/.happy', happyLibDir: '/tmp/happy', happyToolsDir: '/tmp/happy/tools',
            },
        };
        expect(buildResumeLaunch(session, { startedBy: 'daemon', claudeStartingMode: 'remote' })).toEqual({
            cwd: '/tmp/repo',
            args: ['pi', '--started-by', 'daemon', '--resume', 'pi-sess-1'],
        });
        expect(buildResumeLaunch(session, { startedBy: 'daemon', freshConversation: true }).args).toEqual(['pi', '--started-by', 'daemon']);
        expect(() => buildResumeLaunch({ ...session, metadata: { ...session.metadata, piSessionId: undefined } })).toThrow('unsupported flavor "acp"');
    });

    it('builds agy and gemini resume commands from their recorded ACP session ids (fresh or never-run: none)', () => {
        const agySession = { id: 'session-agy', active: false, metadata: { path: '/tmp/repo', flavor: 'agy', agySessionId: 'agy-1', host: 'h', homeDir: '/h', happyHomeDir: '/h/.happy', happyLibDir: '/l', happyToolsDir: '/t' } } as any;
        expect(buildResumeLaunch(agySession, { startedBy: 'daemon' })).toEqual({ cwd: '/tmp/repo', args: ['agy', '--started-by', 'daemon', '--resume', 'agy-1'] });
        expect(buildResumeLaunch(agySession, { startedBy: 'daemon', freshConversation: true }).args).toEqual(['agy', '--started-by', 'daemon']);
        expect(buildResumeLaunch({ ...agySession, metadata: { ...agySession.metadata, agySessionId: undefined } }, { startedBy: 'daemon' }).args).toEqual(['agy', '--started-by', 'daemon']);

        const geminiSession = { id: 'session-gemini', active: false, metadata: { path: '/tmp/repo', flavor: 'gemini', geminiSessionId: 'gem-1', host: 'h', homeDir: '/h', happyHomeDir: '/h/.happy', happyLibDir: '/l', happyToolsDir: '/t' } } as any;
        expect(buildResumeLaunch(geminiSession, { startedBy: 'daemon' })).toEqual({ cwd: '/tmp/repo', args: ['gemini', '--started-by', 'daemon', '--resume', 'gem-1'] });
        expect(buildResumeLaunch(geminiSession, { startedBy: 'daemon', freshConversation: true }).args).toEqual(['gemini', '--started-by', 'daemon']);
        expect(buildResumeLaunch({ ...geminiSession, metadata: { ...geminiSession.metadata, geminiSessionId: undefined } }, { startedBy: 'daemon' }).args).toEqual(['gemini', '--started-by', 'daemon']);
    });

    it('rejects unsupported flavors', () => {
        expect(() => buildResumeLaunch({
            id: 'session-3',
            active: false,
            metadata: {
                path: '/tmp/repo',
                flavor: 'openclaw',
                host: 'localhost',
                homeDir: '/tmp',
                happyHomeDir: '/tmp/.happy',
                happyLibDir: '/tmp/happy',
                happyToolsDir: '/tmp/happy/tools',
            },
        })).toThrow('Happy session session-3 uses unsupported flavor "openclaw".');
    });
});

describe('formatResumeHelp', () => {
    it('mentions the session id command shape', () => {
        expect(formatResumeHelp()).toContain('very-happy resume <happy-session-id>');
    });
});
