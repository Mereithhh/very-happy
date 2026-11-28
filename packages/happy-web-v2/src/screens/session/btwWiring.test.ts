import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('/btw wiring (B-283)', () => {
    it('the composer intercepts /btw before any send path', () => {
        const source = read('./AgentInput.tsx');
        const intercept = source.indexOf('if (routeBtw(value))');
        const firstSend = source.indexOf('sendQueuedItem(item');
        expect(intercept).toBeGreaterThan(0);
        expect(intercept).toBeLessThan(firstSend);
        expect(source).toContain('if (routeBtw(value))');
        // queued items (auto-release / edit / intervene / persisted reload) all exit through sendQueuedItem
        const queuedSend = source.indexOf('const sendQueuedItem = async');
        expect(source.indexOf('if (routeBtw(item.text))')).toBeGreaterThan(queuedSend);
        expect(source.indexOf('if (routeBtw(item.text))')).toBeLessThan(source.indexOf('await deliverQueuedMessage(() => sync.sendMessage(sessionId, item.text'));
        expect(source).toContain('if (!canOfferBtw(session)) return false;');
        expect(source).toContain("command: BTW_COMMAND, description: t('session.btw.commandDescription')");
    });

    it('the detail screen hosts the panel behind ?panel=btw and gates the header button', () => {
        const source = read('./SessionDetailScreen.tsx');
        expect(source).toContain("const btwOpen = panelTab === 'btw' && btwAllowed");
        expect(source).toContain("setPanelRef.current('btw', btwOpenRef.current)");
        expect(source).toContain('btwAllowed={btwAllowed} onPanel={tab=>setPanel(tab,true)}');
        expect(read('./SessionWorkspacePanel.tsx')).toContain('<BtwPanel sessionId={sessionId} embedded active={visible && activeTool===tab.id}');
        expect(source).toContain('onToggleBtw={btwAllowed');
        // B-619: no /btw on a session shared with me (no machine RPC from this account) —
        // B-867: except for an operator grantee, whose /btw goes through the server broker.
        expect(source).toContain('const btwAllowed = !!session && !isMirrorSession(session) && (!sharedWithMe || operator) && canOfferBtw(session);');
        expect(source).toContain('const operator = !!session && canOperate(session);');
        expect(read('./ChatHeader.tsx')).toContain('ch-btw-toggle');
    });

    it('web RPC method names match the CLI handler registrations', () => {
        const ops = read('../../sync/ops.ts');
        const cli = readFileSync(new URL('../../../../happy-cli/src/claude/registerSideQuestionHandler.ts', import.meta.url), 'utf8');
        for (const method of ['btw-ask', 'btw-poll', 'btw-cancel']) {
            expect(ops).toContain(`'${method}'`);
            expect(cli).toContain(`'${method}'`);
        }
        expect(ops).toContain('throwIfRpcError(raw)');
        expect(read('../../sync/suggestionCommandItems.ts')).toContain("'btw',");
        const capability = read('./btwCommand.ts').match(/BTW_CAPABILITY = '([^']+)'/)?.[1];
        expect(capability).toBe('claude-btw-v1');
        expect(readFileSync(new URL('../../../../happy-cli/src/claude/runClaude.ts', import.meta.url), 'utf8')).toContain(`'${capability}'`);
    });

    it('B-861: the Codex wrapper registers the same RPCs and advertises codex-btw-v1; the composer offers 侧聊 while running', () => {
        const runCodex = readFileSync(new URL('../../../../happy-cli/src/codex/runCodex.ts', import.meta.url), 'utf8');
        expect(runCodex).toContain('registerSideQuestionHandler(session.rpcHandlerManager');
        expect(runCodex).toContain('CODEX_BTW_CAPABILITY, CODEX_LIVE_PERMISSION_CAPABILITY]');
        // B-985: a tagged session's /btw runs on the tagged-but-uncounted forwarder entry; untagged, on the account's own overrides.
        expect(runCodex).toContain('side.setAccountOverrides(codexTagging?.sideOverrides ?? codexAccount.overrides)');
        expect(read('./SessionDetailScreen.tsx')).toContain('sideChat={btwAllowed}');
    });
});
