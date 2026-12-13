import { vi, it, expect } from 'vitest';
const h = vi.hoisted(() => ({
  failCancel: false,
  handlers: new Map<string, any>(),
  onUser: null as any,
  shutdown: null as any,
  prompts: [] as any[],
  envelopes: [] as any[],
  cancel: 0,
}));
vi.mock('@/api/api', () => ({
  ApiClient: {
    create: async () => ({ getOrCreateMachine: async () => {}, getOrCreateSession: async () => ({ id: 'fake' }) }),
  },
}));
vi.mock('@/utils/sessionLock', () => ({ claimSessionOrExit: async () => {} }));
vi.mock('@/persistence', () => ({ readSettings: async () => ({ machineId: 'fake' }) }));
vi.mock('@/daemon/machineMetadata', () => ({ getInitialMachineMetadata: () => ({}) }));
vi.mock('@/utils/createSessionMetadata', () => ({ createSessionMetadata: () => ({ state: {}, metadata: {} }) }));
vi.mock('@/daemon/controlClient', () => ({ notifyDaemonSessionStarted: async () => {} }));
vi.mock('@/utils/serverConnectionErrors', () => ({ connectionState: { setBackend: () => {} } }));
vi.mock('@/ui/logger', () => ({ logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }));
vi.mock('@/configuration', () => ({ configuration: { happyHomeDir: process.env.HAPPY_HOME_DIR } }));
vi.mock('./openclawAuth', () => ({ migrateLegacyOpenClawAuth: () => {} }));
vi.mock('@/utils/setupOfflineReconnection', async () => {
  return {
    setupOfflineReconnection: () => ({
      session: {
        keepAlive: () => {},
        rpcHandlerManager: { registerHandler: (k: string, f: unknown) => h.handlers.set(k, f) },
        on: () => {},
        onUserMessage: (f: unknown) => {
          h.onUser = f;
        },
        sendSessionProtocolMessage: (e: any) => h.envelopes.push(e.ev),
        sendSessionEvent: () => {},
        updateMetadata: () => {},
        sendSessionDeath: () => {},
        flush: async () => {},
        close: async () => {},
      },
    }),
  };
});
vi.mock('@/claude/registerKillSessionHandler', () => ({
  registerKillSessionHandler: (_m: unknown, kill: unknown) => {
    h.shutdown = kill;
  },
}));
vi.mock('./OpenClawBackend', () => ({
  OpenClawBackend: class {
    sessionKey = 'fake';
    onMessage() {}
    offMessage() {}
    async startSession() {
      return { sessionId: 'fake' };
    }
    async dispose() {}
    async cancel() {
      h.cancel++;
      if (h.failCancel) throw Error('gateway unavailable');
    }
    async sendPrompt(...args: unknown[]) {
      h.prompts.push(args);
    }
    async getUsageSnapshot() {
      return null;
    }
  },
}));
import { runOpenClaw } from './runOpenClaw';
const opts = { credentials: {} as any, gatewayUrl: 'ws://127.0.0.1:1', gatewayToken: 'test-only' };
for (const fail of [true, false])
  it('stop with cancel failure ' + fail, async () => {
    h.failCancel = fail;
    h.envelopes = [];
    h.prompts = [];
    h.onUser = null;
    h.cancel = 0;
    const pending = runOpenClaw(opts);
    try {
      await vi.waitFor(() => expect(h.onUser).toBeTypeOf('function'));
      h.onUser({ content: { text: 'example' }, meta: { permissionMode: 'default' } });
      await vi.waitFor(() => expect(h.prompts.length).toBe(1));
      const stop = h.handlers.get('abort')();
      if (fail) {
        await expect(stop).rejects.toThrow('gateway');
        expect(h.envelopes.some((e) => e.t === 'turn-end')).toBe(false);
        h.failCancel = false;
        await h.handlers.get('abort')();
      } else await stop;
      await vi.waitFor(() => expect(h.envelopes.some((e) => e.t === 'turn-end')).toBe(true));
      expect(h.envelopes.filter((e) => e.t === 'turn-end')).toMatchObject([{ status: 'cancelled' }]);
      expect(h.cancel).toBe(fail ? 2 : 1);
      expect(h.prompts).toHaveLength(1);
    } finally {
      await h.shutdown();
      await pending;
    }
  });
