import { it, expect } from 'vitest';
import { createReducer, reducer } from '@/sync/reducer/reducer';
import { normalizeRawMessage, RawRecordSchema } from '@/sync/typesRaw';
import { turnTests } from './turnTests';
it('parent and subagent with same cutoff', () => {
  const sub = 'ck9x2q1y8000001lbwx7f7q1a',
    text = 'Tests  18 passed (18)\n'.padEnd(32768, 'x');
  for (const nested of [true, false]) {
    const packets: any[] = [];
    const feed = (ev: unknown, child = false) =>
      packets.push({
        id: 'msg-' + packets.length,
        role: 'agent',
        turn: 'turn-1',
        time: 1000 + packets.length,
        ...(child ? { subagent: sub } : {}),
        ev,
      });
    if (nested)
      feed({
        t: 'tool-call-start',
        call: 'parent',
        title: 'Agent',
        description: 'Check',
        name: 'Agent',
        args: { sessionSubagent: sub, prompt: 'Run tests' },
      });
    feed(
      {
        t: 'tool-call-start',
        call: 'test',
        title: 'Bash',
        description: 'Check',
        name: 'Bash',
        args: { command: 'pnpm vitest run' },
      },
      nested,
    );
    feed({ t: 'tool-call-end', call: 'test', result: { text, truncated: true } }, nested);
    if (nested) feed({ t: 'tool-call-end', call: 'parent', result: { text: 'Done' } });
    const raw = packets.map((data, i) => ({
      ...normalizeRawMessage(
        data.id,
        null,
        data.time,
        RawRecordSchema.parse({ role: 'session', content: { type: 'session', data } }),
      )!,
      seq: i + 1,
    }));
    const msgs = reducer(createReducer(), raw).messages;
    const result = turnTests(msgs);
    expect(result).toMatchObject([{ outcome: 'unknown', truncated: true }]);
  }
});
