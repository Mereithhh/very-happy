import { describe, expect, it, vi } from 'vitest';
import { installBrowserTestGlobals } from '@/testing/browserTestGlobals';

installBrowserTestGlobals();
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { machineRPC: vi.fn() } }));
const { renderToStaticMarkup } = await import('react-dom/server');
const { AgentVersionsGroup } = await import('./AgentVersionsGroup');

const now = 10_000_000;
const daemon = {
    pid: 7, agentVersionEpoch: 1,
    agentVersions: { checkedAt: now - 1000, daemonPid: 7, agents: [
        { id: 'pi', installed: null, latest: '1.3.0', status: 'not-installed' },
        { id: 'codex', installed: '0.154.0', latest: '0.163.0', status: 'update-available' },
    ] },
};

describe('machine page harness rows (B-719)', () => {
    it('identifies a separately managed Codex and offers a safe retry on old npm conflicts', () => {
        const state = { ...daemon, agentVersions: { ...daemon.agentVersions,
            agents: [{ ...daemon.agentVersions.agents[1], managed: true }] } };
        const render = (data: object) => renderToStaticMarkup(<AgentVersionsGroup daemon={data} online now={now} machineId="m1" metadata={{ harnessInstallVersion: 1 }} />);
        expect(render(state)).toContain('Managed by Very Happy');
        const failed = render({ ...daemon, harnessInstall: { harness: 'codex', state: 'failed', at: now, startedAt: now - 50,
            detail: 'npm error Remove the existing file and try again, or run npm with --force' } });
        expect(failed).toContain('separate installation');
        expect(failed).not.toContain('--force');
    });
    it('online: Install / Update are enabled', () => {
        const html = renderToStaticMarkup(<AgentVersionsGroup daemon={daemon} online now={now} machineId="m1" metadata={{ harnessInstallVersion: 1 }} />);
        expect(html).toContain('>Install<');
        expect(html).toContain('>Update<');
        expect(html).not.toMatch(/<button[^>]*disabled[^>]*>[^<]*(Install|Update)</);
    });
    it('offline: rows stay visible but greyed, with the reason', () => {
        const html = renderToStaticMarkup(<AgentVersionsGroup daemon={daemon} online={false} now={now} machineId="m1" metadata={{ harnessInstallVersion: 1 }} />);
        expect(html).toContain('The machine is offline. Bring it online to install.');
        expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBeGreaterThanOrEqual(1);
    });
    it('old daemon: no Install button at all', () => {
        const html = renderToStaticMarkup(<AgentVersionsGroup daemon={daemon} online now={now} machineId="m1" metadata={{}} />);
        expect(html).not.toContain('>Install<');
    });
});

describe('B-894b footer matches the auto-update switch', () => {
    const render = (state: object) => renderToStaticMarkup(<AgentVersionsGroup daemon={state} online now={now} machineId="m1" metadata={{ harnessInstallVersion: 1 }} />);
    it('a daemon with the switch: names it, and no longer claims nothing installs by itself', () => {
        const html = render({ ...daemon, agentAutoUpdate: { enabled: false, rpcAvailable: true, detectedAt: now } });
        expect(html).toContain('Agent auto-update below');
        expect(html).not.toContain('Nothing is installed automatically');
    });
    it('an old daemon renders no switch, so the footer does not point at one', () => {
        const html = render(daemon);
        expect(html).toContain('Nothing is installed automatically');
        expect(html).not.toContain('Agent auto-update');
    });
    it('carries the anchor the model picker link scrolls to', () => {
        expect(render(daemon)).toContain('data-setting-id="machine.agentVersions"');
    });
});
