import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { AGY_NATIVE_PARITY_CAPABILITY, AGY_STEER_CAPABILITY } from '@slopus/happy-wire';
import {
    AGY_DEFAULT_EFFORT,
    AGY_DEFAULT_MODEL,
    AGY_LIVE_PERMISSION_CAPABILITY,
    agyAcpModeFor,
    agySubagentLabel,
    agyToolKind,
    agyToolNameFromUpdate,
    agyToolPresentation,
    normalizeAgyPermissionMode,
    resolveAgyStartupEffort,
    resolveAgyStartupModel,
    shouldSteerAgyTurn,
} from './agyRunner';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { createSessionMetadata } from '@/utils/createSessionMetadata';
import { deriveAcpToolArgs } from './acpToolArgs';
import { AcpSessionManager } from './AcpSessionManager';
import { acpAttachmentKinds } from './promptAttachments';
import { parsePiRunnerArgs } from './piRunnerArgs';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('B-1030 Antigravity CLI (agy) native parity', () => {
    it('normalizes all 5 permission modes and maps them to native agy acp modeIds', () => {
        expect(normalizeAgyPermissionMode('default')).toBe('default');
        expect(normalizeAgyPermissionMode('plan')).toBe('plan');
        expect(normalizeAgyPermissionMode('acceptEdits')).toBe('acceptEdits');
        expect(normalizeAgyPermissionMode('accept-edits')).toBe('acceptEdits');
        expect(normalizeAgyPermissionMode('auto')).toBe('auto');
        expect(normalizeAgyPermissionMode('bypassPermissions')).toBe('bypassPermissions');
        expect(normalizeAgyPermissionMode('yolo')).toBe('bypassPermissions');
        expect(normalizeAgyPermissionMode('invalid')).toBeNull();

        expect(agyAcpModeFor('default')).toBe('default');
        expect(agyAcpModeFor('plan')).toBe('plan');
        expect(agyAcpModeFor('acceptEdits')).toBe('accept-edits');
        expect(agyAcpModeFor('auto')).toBe('auto');
        expect(agyAcpModeFor('bypassPermissions')).toBe('default');
    });

    it('parsePiRunnerArgs accepts auto and accept-edits for agy runner', () => {
        expect(parsePiRunnerArgs(['--permission-mode', 'auto'], { command: 'agy', adapter: 'agy' }).permissionMode).toBe('auto');
        expect(parsePiRunnerArgs(['--permission-mode', 'accept-edits'], { command: 'agy', adapter: 'agy' }).permissionMode).toBe('acceptEdits');
        expect(parsePiRunnerArgs(['--permission-mode', 'yolo'], { command: 'agy', adapter: 'agy' }).permissionMode).toBe('bypassPermissions');
    });

    it('enables full image + file attachments for agy when ACP advertises image support', () => {
        const kinds = acpAttachmentKinds('agy', true);
        expect(kinds).toContain('image/png');
        expect(kinds).toContain('image/jpeg');
        expect(kinds).toContain('*/*');
        expect(acpAttachmentKinds('agy', false)).toEqual([]);
    });

    it('extracts agyTool and maps semantic acpKind in deriveAcpToolArgs', () => {
        expect(agyToolNameFromUpdate({ name: 'update_steps', title: 'Run update_steps' })).toBe('update_steps');
        expect(agyToolNameFromUpdate({ title: 'Run invoke_subagent' })).toBe('invoke_subagent');
        expect(agyToolKind('read_file')).toBe('read');
        expect(agyToolKind('edit_file')).toBe('edit');
        expect(agyToolKind('run_command')).toBe('execute');
        expect(agyToolKind('grep_search')).toBe('search');

        const derived = deriveAcpToolArgs(
            { name: 'read_file', title: 'Run read_file', kind: 'other', rawInput: { Path: '/repo/a.ts' } },
            { agentName: 'agy' },
        );
        expect(derived.agyTool).toBe('read_file');
        expect(derived.acpKind).toBe('read');
        expect(derived.rawInput).toEqual({ Path: '/repo/a.ts' });
    });

    it('projects update_steps to TodoWrite and core tools to native VH tool cards', () => {
        const manager = new AcpSessionManager();
        manager.startTurn();

        const stepEnvs = manager.mapMessage({
            type: 'tool-call',
            toolName: 'other',
            callId: 'c-steps',
            args: deriveAcpToolArgs({
                name: 'update_steps',
                title: 'Run update_steps',
                kind: 'other',
                rawInput: {
                    steps: [
                        { title: 'Inspect code', status: 'done' },
                        { title: 'Implement fix', status: 'in_progress' },
                        { title: 'Deploy', status: 'pending' },
                    ],
                },
            }, { agentName: 'agy' }) as Record<string, unknown>,
        });

        expect(stepEnvs).toHaveLength(1);
        expect(stepEnvs[0].ev).toMatchObject({
            t: 'tool-call-start',
            name: 'TodoWrite',
            title: 'TodoWrite',
            args: {
                todos: [
                    { content: 'Inspect code', status: 'completed', activeForm: 'Inspect code' },
                    { content: 'Implement fix', status: 'in_progress', activeForm: 'Implement fix' },
                    { content: 'Deploy', status: 'pending', activeForm: 'Deploy' },
                ],
            },
        });

        const bashPres = agyToolPresentation({
            agyTool: 'run_command',
            rawInput: { CommandLine: 'pnpm test', toolSummary: 'Run unit tests' },
        });
        expect(bashPres).toMatchObject({
            name: 'Bash',
            title: 'Run unit tests',
            args: { command: 'pnpm test', description: 'Run unit tests' },
        });

        const readPres = agyToolPresentation({
            agyTool: 'read_file',
            rawInput: { Path: '/repo/a.ts', StartLine: 10, EndLine: 25 },
        });
        expect(readPres).toMatchObject({
            name: 'Read',
            args: { file_path: '/repo/a.ts', offset: 10, limit: 16 },
        });
    });

    it('maps invoke_subagent, run_workflow, and swarm add to VH subagent start/stop cards', () => {
        expect(agySubagentLabel({
            agyTool: 'invoke_subagent',
            rawInput: { TypeName: 'research', Role: 'Codebase Scout', Model: 'flash_lite', Prompt: 'Inspect auth' },
        })).toEqual({ description: 'Codebase Scout', subagentType: 'research · flash_lite' });

        expect(agySubagentLabel({
            agyTool: 'run_workflow',
            rawInput: { Description: 'Fan out tests' },
        })).toEqual({ description: 'Fan out tests', subagentType: 'workflow' });

        expect(agySubagentLabel({
            agyTool: 'swarm',
            rawInput: { action: 'add', name: 'reviewer', brief: 'Review PR #42' },
        })).toEqual({ description: 'Review PR #42', subagentType: 'swarm:reviewer' });

        const manager = new AcpSessionManager();
        manager.startTurn();
        const startEnvs = manager.mapMessage({
            type: 'tool-call',
            toolName: 'other',
            callId: 'c-sub',
            args: deriveAcpToolArgs({
                name: 'invoke_subagent',
                title: 'Run invoke_subagent',
                kind: 'other',
                rawInput: { TypeName: 'research', Role: 'Quick Check', Model: 'flash_lite', Prompt: 'Say OK' },
            }, { agentName: 'agy' }) as Record<string, unknown>,
        });
        expect(startEnvs).toHaveLength(2);
        expect(startEnvs[0].ev.t).toBe('tool-call-start');
        expect(startEnvs[1].ev).toEqual({ t: 'start', description: 'Quick Check', subagentType: 'research · flash_lite' });
        const subId = startEnvs[1].subagent;
        expect(subId).toBeTruthy();
        expect((startEnvs[0].ev as any).args.sessionSubagent).toBe(subId);

        const endEnvs = manager.mapMessage({
            type: 'tool-result',
            toolName: 'other',
            callId: 'c-sub',
            result: { text: 'OK' },
        });
        expect(endEnvs).toHaveLength(2);
        expect(endEnvs[1].ev).toEqual({ t: 'stop', status: 'completed' });
        expect(endEnvs[1].subagent).toBe(subId);
    });

    it('wires AGY_NATIVE_PARITY_CAPABILITY, live permission RPC, usage_update, and session_info_update in runAcp/AcpBackend', () => {
        expect(AGY_NATIVE_PARITY_CAPABILITY).toBe('agy-native-parity-v1');
        expect(AGY_LIVE_PERMISSION_CAPABILITY).toBe('agy-live-permission-v1');
        const runAcpSrc = read('./runAcp.ts');
        expect(runAcpSrc).toContain('AGY_NATIVE_PARITY_CAPABILITY');
        expect(runAcpSrc).toContain("if (msg.type === 'event' && msg.name === 'usage_update' && opts.agentName === 'agy')");
        expect(runAcpSrc).toContain("if (msg.type === 'event' && msg.name === 'session_info_update')");
        expect(runAcpSrc).toContain('if (title && !existingTitle) session.applyAgentTitle(title)');
        expect(runAcpSrc).toContain('sanitizeImportTitle(process.env.HAPPY_IMPORT_TITLE)');
        expect(runAcpSrc).toContain('FORK_BACKFILL_CAPABILITY');
        expect(runAcpSrc).toContain("if (opts.agentName === 'agy') {\n        const mode = typeof request?.mode === 'string' ? normalizeAgyPermissionMode(request.mode) : null;");
        const backendSrc = read('./AcpBackend.ts');
        expect(backendSrc).toContain("if (updateType === 'session_info_update')");
    });

    it('preserves initial summary from spawn --title in createSessionMetadata (B-1031)', () => {
        const { metadata } = createSessionMetadata({
            flavor: 'agy',
            machineId: 'm-1',
            summary: { text: '【自测】固定标题', updatedAt: 12345 },
        });
        expect(metadata.summary).toEqual({ text: '【自测】固定标题', updatedAt: 12345 });
    });

    it('defaults agy startup model/effort to gemini-4-neon + high and wires mid-turn steer (B-1035)', async () => {
        expect(AGY_STEER_CAPABILITY).toBe('agy-steer-v1');
        expect(resolveAgyStartupModel({ availableModelCodes: ['gemini-3.1-pro', AGY_DEFAULT_MODEL] })).toBe(AGY_DEFAULT_MODEL);
        expect(resolveAgyStartupModel({ requestedModel: 'gemini-4-carbon', accountDefaultModel: AGY_DEFAULT_MODEL })).toBe('gemini-4-carbon');
        expect(resolveAgyStartupModel({ accountDefaultModel: 'gemini-4-carbon' })).toBe('gemini-4-carbon');
        expect(resolveAgyStartupModel({ availableModelCodes: ['custom-only'] })).toBeNull();
        expect(resolveAgyStartupModel({ availableModelCodes: ['gemini-3.1-pro', AGY_DEFAULT_MODEL], preserveLoadedConfig: true })).toBeNull();
        expect(resolveAgyStartupModel({ requestedModel: 'gemini-4-carbon', availableModelCodes: ['gemini-4-carbon'], preserveLoadedConfig: true })).toBe('gemini-4-carbon');

        expect(resolveAgyStartupEffort({ availableThoughtCodes: ['low', 'high'] })).toBe(AGY_DEFAULT_EFFORT);
        expect(resolveAgyStartupEffort({ currentEffort: 'xhigh', availableThoughtCodes: ['low', 'high', 'xhigh'] })).toBe('xhigh');
        expect(resolveAgyStartupEffort({ availableThoughtCodes: ['low', 'medium'] })).toBeNull();
        expect(resolveAgyStartupEffort({ availableThoughtCodes: ['low', 'high'], preserveLoadedConfig: true })).toBeNull();
        expect(resolveAgyStartupEffort({ currentEffort: 'xhigh', availableThoughtCodes: ['low', 'high', 'xhigh'], preserveLoadedConfig: true })).toBe('xhigh');

        expect(shouldSteerAgyTurn({ agentName: 'agy', delivery: 'steer', fromPeer: false, thinking: true })).toBe(true);
        expect(shouldSteerAgyTurn({ agentName: 'agy', delivery: 'steer', fromPeer: true, thinking: true })).toBe(false);
        expect(shouldSteerAgyTurn({ agentName: 'agy', delivery: 'queue', fromPeer: false, thinking: true })).toBe(false);
        expect(shouldSteerAgyTurn({ agentName: 'agy', delivery: 'steer', fromPeer: false, thinking: false })).toBe(false);

        const q = new MessageQueue2<{ tag: string }>((m) => m.tag);
        q.push('queued-1', { tag: 'a' });
        q.pushSteer('steer-1', { tag: 'a' });
        q.pushSteer('steer-2', { tag: 'a' });
        const b1 = await q.waitForMessagesAndGetAsString();
        const b2 = await q.waitForMessagesAndGetAsString();
        const b3 = await q.waitForMessagesAndGetAsString();
        expect([b1?.message, b2?.message, b3?.message]).toEqual(['steer-1', 'steer-2', 'queued-1']);

        const runAcpSrc = read('./runAcp.ts');
        expect(runAcpSrc).toContain('AGY_LIVE_PERMISSION_CAPABILITY, AGY_NATIVE_PARITY_CAPABILITY, AGY_STEER_CAPABILITY');
        expect(runAcpSrc).toContain('const targetModel = resolveAgyStartupModel({');
        expect(runAcpSrc).toContain('const targetEffort = resolveAgyStartupEffort({');
        expect(runAcpSrc).toContain('preserveLoadedConfig: Boolean(resumeId && started.resumed === \'loaded\')');
        expect(runAcpSrc).toContain('messageQueue.pushSteer(mainAgent ? await mainAgent.prompt(');
    });
});
