import { describe, expect, it } from 'vitest';
import { parseRoomMentions, selectOrgAgentMachine, truncateUtf8 } from './orgs';

describe('parseRoomMentions', () => {
    it('extracts unique lowercase handles and ignores emails and code', () => {
        const text = [
            'Hey @JoJo and @ai-cto, please check alice@acme.com.',
            'Inline `@ignored_inline` and repeat @jojo.',
            '```ts',
            '@ignored_fenced class Foo {}',
            '```',
            '中文逗号，@infra_bot 来看看',
        ].join('\n');
        expect(parseRoomMentions(text)).toEqual(['jojo', 'ai-cto', 'infra_bot']);
    });

    it('returns empty array for plain text with no mentions', () => {
        expect(parseRoomMentions('hello world foo@bar.com')).toEqual([]);
    });
});

describe('selectOrgAgentMachine', () => {
    it('reuses warm bound machine when online and allowed', () => {
        expect(selectOrgAgentMachine({
            preferredMachineIds: ['m1', 'm2'],
            offlinePolicy: 'fallback',
            onlineMachineIds: new Set(['m1', 'm2']),
            boundMachineId: 'm2',
        })).toEqual({ machineId: 'm2', status: 'queued', reusedBound: true });
    });

    it('falls back to highest priority online machine when primary is offline', () => {
        expect(selectOrgAgentMachine({
            preferredMachineIds: ['m1', 'm2', 'm3'],
            offlinePolicy: 'fallback',
            onlineMachineIds: new Set(['m3']),
            boundMachineId: 'm1',
        })).toEqual({ machineId: 'm3', status: 'queued', reusedBound: false });
    });

    it('pins to primary and offline_queues in queue policy when primary is offline', () => {
        expect(selectOrgAgentMachine({
            preferredMachineIds: ['m1', 'm2'],
            offlinePolicy: 'queue',
            onlineMachineIds: new Set(['m2']),
            boundMachineId: null,
        })).toEqual({ machineId: 'm1', status: 'offline_queued', reusedBound: false });
    });

    it('picks any online machine when preferredMachineIds is empty', () => {
        expect(selectOrgAgentMachine({
            preferredMachineIds: [],
            offlinePolicy: 'fallback',
            onlineMachineIds: new Set(['m9']),
            boundMachineId: null,
        })).toEqual({ machineId: 'm9', status: 'queued', reusedBound: false });
    });

    it('returns offline_queued with null machineId when nothing is online', () => {
        expect(selectOrgAgentMachine({
            preferredMachineIds: [],
            offlinePolicy: 'fallback',
            onlineMachineIds: new Set(),
            boundMachineId: null,
        })).toEqual({ machineId: null, status: 'offline_queued', reusedBound: false });
    });
});

describe('truncateUtf8', () => {
    it('truncates multi-byte UTF-8 safely on character boundaries', () => {
        const res = truncateUtf8('你好世界ABC', 7);
        expect(res.truncated).toBe(true);
        expect(res.text).toBe('你好');
        expect(truncateUtf8('hello', 10)).toEqual({ text: 'hello', truncated: false });
    });
});
