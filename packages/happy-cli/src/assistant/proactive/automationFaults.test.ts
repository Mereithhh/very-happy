import { describe, expect, it } from 'vitest'
import { classifyRunFailure, emptyFaultState, faultBriefLines, parseFaultState, runErrorText, stepAutomationFaults, type FaultRun, type FaultState } from './automationFaults'
import { eventsFromRuns } from './sources'

const T0 = Date.UTC(2026, 10, 20, 0, 0, 0)
const H = 60 * 60_000
let seq = 0
const run = (over: Partial<FaultRun> & { at: number }): FaultRun => ({
    id: `run-${++seq}`, automationId: 'auto-a', automationName: 'nightly-sync', status: 'failed', error: 'script exited 1', attentionReason: 'turn_failed',
    sessionId: null, finishedAt: over.at, updatedAt: over.at, exitCode: 1, needsAttention: false, ackedAt: null, ...over,
})

/** Feed runs one poll at a time (each run its own poll); returns all wake events. */
function feed(runs: FaultRun[], opts: { mutes?: Array<{ automationId: string; until: number | null }>; state?: FaultState } = {}) {
    let state = opts.state ?? emptyFaultState()
    const events = []
    const held = []
    const recovered = []
    for (const r of runs) {
        const res = stepAutomationFaults(state, [r], { now: r.finishedAt!, mutes: opts.mutes ?? [] })
        state = res.state
        events.push(...res.events); held.push(...res.held); recovered.push(...res.recovered)
    }
    return { state, events, held, recovered }
}

describe('B-989 automation fault wakes', () => {
    it('16 failures in a row wake once', () => {
        const runs = Array.from({ length: 16 }, (_, i) => run({ at: T0 + i * H }))
        const { events, state } = feed(runs)
        expect(events).toHaveLength(1)
        expect(events[0].key).toBe(`auto-fail:auto-a:${T0}`)
        expect(events[0].kind).toBe('automation_failed')
        expect(events[0].detail).toContain('自动化 auto-a')
        expect(state.entries['auto-a'].streak?.count).toBe(16)
    })

    it('recovery ends the streak without a wake, and is kept for the brief', () => {
        const runs = [run({ at: T0 }), run({ at: T0 + H }), run({ at: T0 + 2 * H, status: 'done', error: null })]
        const { events, recovered, state } = feed(runs)
        expect(events).toHaveLength(1)
        expect(recovered).toEqual([expect.objectContaining({ automationId: 'auto-a', count: 2, start: T0, recoveredAt: T0 + 2 * H, woke: true })])
        expect(state.entries['auto-a'].streak).toBeNull()
        expect(faultBriefLines(state, T0, T0 + 3 * H)).toEqual(['- nightly-sync (auto-a): 已恢复（失败 2 次，持续 2 小时）'])
        // a later failure is a new fault → wakes again
        const again = feed([run({ at: T0 + 5 * H })], { state })
        expect(again.events.map(e => e.key)).toEqual([`auto-fail:auto-a:${T0 + 5 * H}`])
    })

    it('a different error category is a new fault and wakes again', () => {
        const runs = [run({ at: T0 }), run({ at: T0 + H }), run({ at: T0 + 2 * H, error: 'authentication_failed', exitCode: null }), run({ at: T0 + 3 * H, error: 'authentication_failed', exitCode: null })]
        const { events } = feed(runs)
        expect(events.map(e => e.key)).toEqual([`auto-fail:auto-a:${T0}`, `auto-fail:auto-a:${T0 + 2 * H}`])
        expect(events[1].detail).toContain('鉴权失败')
    })

    it('upstream transient errors wake only on the 3rd failure in a row', () => {
        const t = (at: number) => run({ at, error: 'API Error 429', exitCode: null })
        expect(feed([t(T0), t(T0 + 10 * 60_000)]).events).toHaveLength(0)
        const three = feed([t(T0), t(T0 + 10 * 60_000), t(T0 + 20 * 60_000)])
        expect(three.events).toHaveLength(1)
        expect(three.events[0].key).toBe(`auto-fail:auto-a:${T0}`)
        expect(three.held.filter(h => h.reason === 'transient_early')).toHaveLength(2)
    })

    it('B-989b: a 529 (server_error or API Error 529) is transient — wakes on the 3rd, not as 会话异常', () => {
        for (const error of ['server_error', 'API Error 529']) {
            const t = (at: number) => run({ at, error, exitCode: null })
            expect(feed([t(T0), t(T0 + 60_000)]).events).toHaveLength(0)
            const three = feed([t(T0), t(T0 + 60_000), t(T0 + 120_000)])
            expect(three.events).toHaveLength(1)
            expect(three.events[0].detail).toContain('上游临时错误')
            expect(three.state.entries['auto-a'].streak?.category).toBe('transient')
        }
    })

    it('…or once the transient streak is 2 hours old', () => {
        const t = (at: number) => run({ at, error: 'overloaded_error', exitCode: null })
        expect(feed([t(T0), t(T0 + 2 * H)]).events).toHaveLength(1)
        expect(feed([t(T0), t(T0 + 2 * H - 60_000)]).events).toHaveLength(0)
    })

    it('a run still open in 「需要我决策」 does not wake', () => {
        const { events, held } = feed([run({ at: T0, needsAttention: true, ackedAt: null })])
        expect(events).toHaveLength(0)
        expect(held).toEqual([{ automationId: 'auto-a', reason: 'in_decisions' }])
        // acknowledged on the board → the next failure of the streak may wake
        const acked = feed([run({ at: T0, needsAttention: true }), run({ at: T0 + H, needsAttention: true, ackedAt: T0 + 30 * 60_000 })])
        expect(acked.events).toHaveLength(1)
    })

    it('muted: no wake while muted; wakes again once the mute expires', () => {
        const mutes = [{ automationId: 'auto-a', until: T0 + 3 * H }]
        const during = feed([run({ at: T0 }), run({ at: T0 + H }), run({ at: T0 + 2 * H })], { mutes })
        expect(during.events).toHaveLength(0)
        expect(during.held.every(h => h.reason === 'muted')).toBe(true)
        const after = feed([run({ at: T0 + 4 * H })], { mutes, state: during.state })
        expect(after.events).toHaveLength(1)
        // muted for good
        expect(feed([run({ at: T0 })], { mutes: [{ automationId: 'auto-a', until: null }] }).events).toHaveLength(0)
        // another automation is not affected
        expect(feed([run({ at: T0, automationId: 'auto-b' })], { mutes }).events).toHaveLength(1)
    })

    it('the same run seen again (overlapping polls) is counted once', () => {
        const r = run({ at: T0 })
        let res = stepAutomationFaults(emptyFaultState(), [r], { now: T0, mutes: [] })
        res = stepAutomationFaults(res.state, [r, run({ at: T0 + H })], { now: T0 + H, mutes: [] })
        expect(res.state.entries['auto-a'].streak?.count).toBe(2)
        expect(res.events).toHaveLength(0)
    })

    it('baseline (first start) and a pre-B-989 `run:` key count as already woken', () => {
        const r = run({ at: T0 })
        expect(stepAutomationFaults(emptyFaultState(), [r], { now: T0, mutes: [], baseline: true }).events).toHaveLength(0)
        expect(stepAutomationFaults(emptyFaultState(), [r], { now: T0, mutes: [], legacySeen: k => k === `run:${r.id}` }).events).toHaveLength(0)
    })

    it('skipped and running runs neither count nor end a streak', () => {
        const { events, state } = feed([run({ at: T0 }), run({ at: T0 + H, status: 'skipped' }), run({ at: T0 + 2 * H, status: 'running' }), run({ at: T0 + 3 * H })])
        expect(events).toHaveLength(1)
        expect(state.entries['auto-a'].streak?.count).toBe(2)
    })

    it('state survives a round trip through JSON', () => {
        const { state } = feed([run({ at: T0 }), run({ at: T0 + H })])
        expect(parseFaultState(JSON.parse(JSON.stringify(state)))).toEqual(state)
        expect(parseFaultState(undefined)).toEqual(emptyFaultState())
        expect(parseFaultState({ entries: { x: { lastAt: 'no' } }, recoveries: [{}] })).toEqual(emptyFaultState())
    })
})

describe('B-989 error text and categories', () => {
    it('never shows "success": empty / success errors fall back to the attention reason', () => {
        expect(runErrorText({ error: 'success', attentionReason: 'turn_failed' })).toBe('turn_failed')
        expect(runErrorText({ error: '', attentionReason: null })).toBe('failed')
        expect(runErrorText({ error: 'API Error 429', attentionReason: 'turn_failed' })).toBe('API Error 429')
        const [ev] = eventsFromRuns([{ id: 'r', automationName: 'nightly', status: 'failed', error: 'success', attentionReason: 'turn_failed', sessionId: null, finishedAt: T0, updatedAt: T0 }], { since: 0, now: T0 })
        expect(ev.title).toBe('nightly：turn_failed')
    })

    it('classifies upstream transient / auth / script exit / session', () => {
        expect(classifyRunFailure({ error: 'API Error 429', attentionReason: null, exitCode: null })).toBe('transient')
        expect(classifyRunFailure({ error: 'API Error: 529 overloaded', attentionReason: null, exitCode: null })).toBe('transient')
        expect(classifyRunFailure({ error: 'request timed out', attentionReason: null, exitCode: null })).toBe('transient')
        expect(classifyRunFailure({ error: 'Failed to authenticate', attentionReason: null, exitCode: null })).toBe('auth')
        expect(classifyRunFailure({ error: 'exit 2', attentionReason: null, exitCode: 2 })).toBe('exit')
        expect(classifyRunFailure({ error: 'success', attentionReason: 'turn_failed', exitCode: null })).toBe('session')
        // B-989b: Anthropic error codes a synthetic assistant frame carries.
        for (const code of ['server_error', 'overloaded_error', 'rate_limit_error', 'api_error']) {
            expect(classifyRunFailure({ error: code, attentionReason: null, exitCode: null })).toBe('transient')
        }
        expect(classifyRunFailure({ error: 'API Error 529', attentionReason: null, exitCode: null })).toBe('transient')
    })
})
