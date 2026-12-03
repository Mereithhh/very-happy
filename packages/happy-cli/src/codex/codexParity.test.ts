import { describe, expect, it } from 'vitest';
import { parseCodexNativeArgs } from './cliArgs';
import { unsupportedEffortReason } from './effortSupport';
import { codexReviewCommand, isCodexControlText } from './codexClearCommand';
import { isDescendantThread, readChildThread } from './readChildThread';
import { mapCodexCollaborationItem, mapCodexMcpMessageToSessionEnvelopes, mapCodexThreadToSessionEnvelopes } from './utils/sessionProtocolMapper';
import { codexStrippedEnvKeys, resolveCodexAccount } from '@/agentProfiles/codexAccount';
import { parseCodexProviders } from '@/agentProfiles/codexConfig';
import { parseAccountsFile } from '@/agentProfiles/store';

describe('B-1016 Codex native parity', () => {
    it('parseCodexNativeArgs extracts process flags, profile, model, add-dir, search, approve-for-me, worktree', () => {
        const parsed = parseCodexNativeArgs([
            '-c', 'model_reasoning_effort="high"',
            '--enable', 'multi_agent_v2',
            '--disable=memories',
            '--profile', 'fast',
            '-m', 'gpt-6-sol',
            '--add-dir', '/extra/a',
            '--add-dir=/extra/b',
            '--search',
            '--approve-for-me',
            '--worktree',
            '--yolo',
        ]);
        expect(parsed.processArgs).toEqual([
            '-c', 'model_reasoning_effort="high"',
            '--enable', 'multi_agent_v2',
            '--disable', 'memories',
            '-c', 'web_search="live"',
            '--enable', 'guardian_approval',
        ]);
        expect(parsed.profile).toBe('fast');
        expect(parsed.model).toBe('gpt-6-sol');
        expect(parsed.additionalDirectories).toEqual(['/extra/a', '/extra/b']);
        expect(parsed.search).toBe(true);
        expect(parsed.approveForMe).toBe(true);
        expect(parsed.worktree).toBe(true);
        expect(parsed.remainingArgs).toEqual(['--yolo']);
    });

    it('unsupportedEffortReason leaves custom models with empty supportedReasoningEfforts to Codex', () => {
        const customCatalog = [
            { model: 'kimi-custom', isDefault: true, supportedReasoningEfforts: [] },
        ];
        expect(unsupportedEffortReason(customCatalog, 'kimi-custom', 'high')).toBeNull();
    });

    it('preserveOtherProviders keeps unrelated config.toml provider env_keys for cross-provider [agents.*]', () => {
        const providers = parseCodexProviders(
            '[model_providers.hubA]\nbase_url = "https://a/v1"\nenv_key = "HUB_A_KEY"\n\n' +
            '[model_providers.hubB]\nbase_url = "https://b/v1"\nenv_key = "HUB_B_KEY"\n',
        );
        expect(codexStrippedEnvKeys(providers, 'hubA')).toEqual(['CODEX_API_KEY', 'OPENAI_API_KEY', 'HUB_A_KEY']);
        const accounts = parseAccountsFile({
            accounts: {
                acc: {
                    agent: 'codex',
                    kind: 'codex-provider',
                    label: 'Hub A',
                    provider: 'hubA',
                    key: { source: 'file', path: '/keys/a' },
                    preserveOtherProviders: true,
                },
            },
        });
        const resolved = resolveCodexAccount('s', {
            home: '/h',
            accounts,
            bindings: { s: { account: 'acc' } },
            providers,
            fileReadable: (p) => p === '/keys/a',
            env: {},
            nodePath: '/node',
            envKeyCopyPath: () => '/tmp/k',
        });
        expect(resolved.kind).toBe('active');
        if (resolved.kind === 'active') {
            expect(resolved.unset).toContain('HUB_A_KEY');
            expect(resolved.unset).not.toContain('HUB_B_KEY');
        }
    });

    it('codexReviewCommand recognizes /review and /review <target> as control commands', () => {
        expect(codexReviewCommand('/review')).toEqual({ target: '' });
        expect(codexReviewCommand('/review origin/main')).toEqual({ target: 'origin/main' });
        expect(codexReviewCommand('please /review')).toBeNull();
        expect(isCodexControlText('/review')).toBe(true);
    });

    it('isDescendantThread & readChildThread traverse grandchild threads while rejecting unrelated threads', async () => {
        const threads: Record<string, any> = {
            root: { id: 'root', turns: [{ id: 't1', items: [{ type: 'collabAgentToolCall', id: 'c1', tool: 'spawn_agent', receiverThreadIds: ['child1'] }] }] },
            child1: { id: 'child1', turns: [{ id: 't2', items: [{ type: 'collabAgentToolCall', id: 'c2', tool: 'spawn_agent', receiverThreadIds: ['grand1'] }] }] },
            grand1: { id: 'grand1', turns: [{ id: 't3', items: [{ type: 'agentMessage', id: 'm1', text: 'grandchild done' }] }] },
            alien: { id: 'alien', turns: [] },
        };
        const client = {
            threadId: 'root',
            readThread: async ({ threadId }: { threadId: string }) => ({ thread: threads[threadId] }),
        };
        expect(await isDescendantThread(client, 'grand1')).toBe(true);
        expect(await isDescendantThread(client, 'alien')).toBe(false);
        const res = await readChildThread(client, 'grand1', { includeDescendants: true });
        expect(res.envelopes.some((e) => e.ev.t === 'text' && e.ev.text === 'grandchild done')).toBe(true);
        await expect(readChildThread(client, 'alien', { includeDescendants: true })).rejects.toThrow('Thread is not a child of this session');
    });

    it('preserves rich collaboration metadata and maps live mcpToolCall / webSearch / plan / child_thread_error', () => {
        const collab = mapCodexCollaborationItem({
            type: 'collabAgentToolCall',
            id: 'col1',
            tool: 'spawn_agent',
            prompt: 'Audit DB',
            model: 'gpt-6-sol',
            senderThreadId: 'root',
            reasoningEffort: 'high',
            agentRole: 'reviewer',
            agentNickname: 'db-reviewer',
            forkContext: true,
            receiverThreadIds: ['c1'],
            status: 'completed',
        });
        expect(collab[0].ev.t).toBe('tool-call-start');
        if (collab[0].ev.t === 'tool-call-start') {
            expect(collab[0].ev.args).toMatchObject({
                senderThreadId: 'root',
                reasoningEffort: 'high',
                agentRole: 'reviewer',
                agentNickname: 'db-reviewer',
                forkContext: true,
            });
        }

        const liveState = {
            currentTurnId: 't1',
            startedSubagents: new Set<string>(),
            activeSubagents: new Set<string>(),
            providerSubagentToSessionSubagent: new Map<string, string>(),
            labeledSubagents: new Set<string>(),
        };
        const mcpStart = mapCodexMcpMessageToSessionEnvelopes({
            type: 'mcp_tool_call_begin',
            call_id: 'm1',
            server: 'github',
            tool: 'list_prs',
            arguments: { repo: 'very-happy' },
        }, liveState);
        expect(mcpStart.envelopes[0].ev).toMatchObject({ t: 'tool-call-start', name: 'McpTool', title: 'github.list_prs' });

        const webStart = mapCodexMcpMessageToSessionEnvelopes({
            type: 'web_search_begin',
            call_id: 'w1',
            query: 'codex app-server',
        }, liveState);
        expect(webStart.envelopes[0].ev).toMatchObject({ t: 'tool-call-start', name: 'WebSearch' });

        const hist = mapCodexThreadToSessionEnvelopes({
            turns: [{
                id: 't1',
                items: [
                    { type: 'webSearch', id: 'ws1', query: 'foo', result: 'bar', status: 'completed' },
                    { type: 'plan', id: 'pl1', text: 'Step 1' },
                    { type: 'contextCompaction', id: 'cc1' },
                ],
            }],
        });
        expect(hist.some((e) => e.ev.t === 'tool-call-start' && e.ev.name === 'WebSearch')).toBe(true);
        expect(hist.some((e) => e.ev.t === 'text' && e.ev.text === 'Step 1')).toBe(true);
        expect(hist.some((e) => e.ev.t === 'text' && e.ev.text.includes('compacted'))).toBe(true);
    });
});
