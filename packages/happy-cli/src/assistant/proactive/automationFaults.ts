/**
 * B-989: automation failures wake the main agent once per FAULT, not once per run.
 * Pure — the wake engine keeps the state in `proactive-state.json` (`faults`).
 *
 * A fault is a streak of consecutive failed runs of one automation with the same
 * error category. Rules, in order:
 *  1. one wake per streak, key `auto-fail:<automationId>:<streakStart>`; later
 *     failures of the streak only add to its count;
 *  2. the next `done` run ends the streak and never wakes (the recovery is kept
 *     for the morning brief: 「已恢复（失败 N 次，持续 X）」);
 *  3. a different category (upstream transient / auth / script exit / session)
 *     is a new fault and may wake again;
 *  4. no wake while the run is still open in 「需要我决策」 (needsAttention, not
 *     acked) — the owner already has a card for it;
 *  5. upstream transient errors wake only from the 3rd failure in a row or once
 *     the streak is 2 hours old;
 *  6. a muted automation (config `mutedAutomations`) never wakes.
 * Skipped / running runs neither count nor end a streak.
 */

import { automationMuteOf, type AutomationRun, type MainAgentAutomationMute } from '@slopus/happy-wire'
import { oneLine } from './ledger'
import type { WakeEvent } from './wake'

export const FAULT_CATEGORIES = ['transient', 'auth', 'exit', 'session'] as const
export type FaultCategory = typeof FAULT_CATEGORIES[number]
export const FAULT_CATEGORY_LABEL: Record<FaultCategory, string> = {
    transient: '上游临时错误',
    auth: '鉴权失败',
    exit: '脚本退出码非 0',
    session: '会话异常',
}
export const TRANSIENT_WAKE_COUNT = 3
export const TRANSIENT_WAKE_MS = 2 * 60 * 60_000
const KEEP_MS = 7 * 24 * 60 * 60_000
const KEEP_MAX = 500
const RECOVERIES_MAX = 30

export type FaultRun = Pick<AutomationRun, 'id' | 'automationId' | 'automationName' | 'status' | 'error' | 'attentionReason' | 'sessionId' | 'finishedAt' | 'updatedAt' | 'exitCode' | 'needsAttention'> & { ackedAt?: number | null }

export type FaultStreak = { start: number; category: FaultCategory; count: number; lastAt: number; lastRunId: string; woke: boolean }
/** Per automation: the newest run already counted, and the open streak. */
export type FaultEntry = { name: string; lastAt: number; seenRunIds: string[]; streak: FaultStreak | null }
export type FaultRecovery = { automationId: string; name: string; count: number; start: number; recoveredAt: number; woke: boolean }
export type FaultState = { entries: Record<string, FaultEntry>; recoveries: FaultRecovery[] }

export function emptyFaultState(): FaultState {
    return { entries: {}, recoveries: [] }
}

export function parseFaultState(raw: unknown): FaultState {
    const out = emptyFaultState()
    if (!raw || typeof raw !== 'object') return out
    const r = raw as { entries?: unknown; recoveries?: unknown }
    if (r.entries && typeof r.entries === 'object') {
        for (const [id, e] of Object.entries(r.entries as Record<string, any>)) {
            if (!e || typeof e !== 'object' || typeof e.lastAt !== 'number') continue
            const s = e.streak
            const streak: FaultStreak | null = s && typeof s.start === 'number' && (FAULT_CATEGORIES as readonly string[]).includes(s.category)
                && Number.isInteger(s.count) && typeof s.lastAt === 'number'
                ? { start: s.start, category: s.category, count: s.count, lastAt: s.lastAt, lastRunId: String(s.lastRunId ?? ''), woke: s.woke === true }
                : null
            out.entries[id] = { name: typeof e.name === 'string' ? e.name : id, lastAt: e.lastAt, seenRunIds: Array.isArray(e.seenRunIds) ? e.seenRunIds.filter((x: unknown) => typeof x === 'string').slice(-20) : [], streak }
        }
    }
    if (Array.isArray(r.recoveries)) {
        out.recoveries = r.recoveries.filter((x: any) => x && typeof x.automationId === 'string' && Number.isInteger(x.count) && typeof x.start === 'number' && typeof x.recoveredAt === 'number')
            .map((x: any) => ({ automationId: x.automationId, name: String(x.name ?? x.automationId), count: x.count, start: x.start, recoveredAt: x.recoveredAt, woke: x.woke === true }))
            .slice(-RECOVERIES_MAX)
    }
    return out
}

// B-989b: also the Anthropic error codes a synthetic assistant frame carries (`server_error` for a 529).
const TRANSIENT = /\b(?:429|500|502|503|504|529)\b|\b(?:server_error|overloaded_error|rate_limit_error|api_error)\b|overloaded|rate[ _-]?limit|too many requests|time(?:d)?[ _-]?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|network error|upstream/i
const AUTH = /\b40[13]\b|authenticat|unauthori[sz]ed|forbidden|invalid api key|oauth|please run \/login|credential/i

/** The failure's text: the run's error, unless it is empty or the old `success` mislabel (P1-1) — then attentionReason. */
export function runErrorText(run: Pick<FaultRun, 'error' | 'attentionReason'>): string {
    const error = (run.error ?? '').trim()
    return error && error.toLowerCase() !== 'success' ? error : (run.attentionReason ?? '').trim() || 'failed'
}

export function classifyRunFailure(run: Pick<FaultRun, 'error' | 'attentionReason' | 'exitCode'>): FaultCategory {
    const text = runErrorText(run)
    if (AUTH.test(text)) return 'auth'
    if (TRANSIENT.test(text)) return 'transient'
    if (typeof run.exitCode === 'number' && run.exitCode !== 0) return 'exit'
    return 'session'
}

export function faultWakeKey(automationId: string, streakStart: number): string {
    return `auto-fail:${automationId}:${streakStart}`
}

/** Open in 「需要我决策」: flagged and not acknowledged. */
export function runInDecisions(run: Pick<FaultRun, 'needsAttention' | 'ackedAt'>): boolean {
    return run.needsAttention === true && (run.ackedAt === null || run.ackedAt === undefined)
}

export function formatDuration(ms: number): string {
    const minutes = Math.max(0, Math.round(ms / 60_000))
    if (minutes < 60) return `${minutes} 分钟`
    const hours = Math.round(minutes / 6) / 10
    return hours < 48 ? `${hours} 小时` : `${Math.round(hours / 24)} 天`
}

export type FaultStepResult = { state: FaultState; events: WakeEvent[]; recovered: FaultRecovery[]; held: Array<{ automationId: string; reason: 'muted' | 'in_decisions' | 'transient_early' }> }

/**
 * Feed the runs seen this poll (any status, any order). `legacySeen`: a pre-B-989 `run:<id>` key already woke
 * for that run — its streak counts as woken. `baseline`: the first start — record, never wake.
 */
export function stepAutomationFaults(prev: FaultState, runs: readonly FaultRun[], ctx: { now: number; mutes: readonly MainAgentAutomationMute[]; legacySeen?: (key: string) => boolean; baseline?: boolean }): FaultStepResult {
    const state: FaultState = { entries: Object.fromEntries(Object.entries(prev.entries).map(([k, v]) => [k, { ...v, seenRunIds: [...v.seenRunIds], streak: v.streak ? { ...v.streak } : null }])), recoveries: [...prev.recoveries] }
    const events: WakeEvent[] = []
    const recovered: FaultRecovery[] = []
    const held: FaultStepResult['held'] = []
    const at = (r: FaultRun) => r.finishedAt ?? r.updatedAt
    const terminal = runs.filter(r => (r.status === 'failed' || r.status === 'done') && r.automationId).sort((a, b) => at(a) - at(b))
    const touched = new Map<string, FaultRun>()
    for (const run of terminal) {
        const entry = state.entries[run.automationId] ??= { name: run.automationName, lastAt: 0, seenRunIds: [], streak: null }
        if (at(run) < entry.lastAt || entry.seenRunIds.includes(run.id)) continue
        entry.lastAt = at(run)
        entry.name = run.automationName
        entry.seenRunIds = [...entry.seenRunIds, run.id].slice(-20)
        if (run.status === 'done') {
            if (entry.streak) {
                const r: FaultRecovery = { automationId: run.automationId, name: run.automationName, count: entry.streak.count, start: entry.streak.start, recoveredAt: at(run), woke: entry.streak.woke }
                recovered.push(r)
                state.recoveries = [...state.recoveries, r].slice(-RECOVERIES_MAX)
                entry.streak = null
            }
            touched.delete(run.automationId)
            continue
        }
        const category = classifyRunFailure(run)
        if (!entry.streak || entry.streak.category !== category) {
            entry.streak = { start: at(run), category, count: 1, lastAt: at(run), lastRunId: run.id, woke: ctx.baseline === true || ctx.legacySeen?.(`run:${run.id}`) === true }
        } else {
            entry.streak.count++
            entry.streak.lastAt = at(run)
            entry.streak.lastRunId = run.id
            if (ctx.legacySeen?.(`run:${run.id}`)) entry.streak.woke = true
        }
        touched.set(run.automationId, run)
    }
    // One decision per automation per poll, on its newest failed run.
    for (const [automationId, run] of touched) {
        const entry = state.entries[automationId]
        const streak = entry?.streak
        if (!streak || streak.woke) continue
        if (automationMuteOf(ctx.mutes, automationId, ctx.now)) { held.push({ automationId, reason: 'muted' }); continue }
        if (runInDecisions(run)) { held.push({ automationId, reason: 'in_decisions' }); continue }
        if (streak.category === 'transient' && streak.count < TRANSIENT_WAKE_COUNT && streak.lastAt - streak.start < TRANSIENT_WAKE_MS) { held.push({ automationId, reason: 'transient_early' }); continue }
        streak.woke = true
        const error = runErrorText(run)
        events.push({
            key: faultWakeKey(automationId, streak.start), kind: 'automation_failed',
            title: `${run.automationName}：${oneLine(error, 90)}`,
            detail: [`自动化 ${automationId}`, `run ${run.id}`, FAULT_CATEGORY_LABEL[streak.category], `连续失败 ${streak.count} 次`, streak.count > 1 ? `持续 ${formatDuration(streak.lastAt - streak.start)}` : '', run.sessionId ? `会话 ${run.sessionId}` : '']
                .filter(Boolean).join(' · '),
            sessionId: run.sessionId ?? null, at: ctx.now,
        })
    }
    // Forget automations quiet for a week with no open streak.
    const keep = Object.entries(state.entries).filter(([, e]) => e.streak !== null || ctx.now - e.lastAt < KEEP_MS).sort((a, b) => b[1].lastAt - a[1].lastAt).slice(0, KEEP_MAX)
    state.entries = Object.fromEntries(keep)
    return { state, events, recovered, held }
}

/** Morning brief lines for the faults the daemon is tracking (open streaks + recoveries since `since`). Pure. */
export function faultBriefLines(state: FaultState, since: number, now: number): string[] {
    const open = Object.entries(state.entries).filter(([, e]) => e.streak).map(([id, e]) =>
        `- ${e.name} (${id}): 仍在失败，${FAULT_CATEGORY_LABEL[e.streak!.category]}，连续 ${e.streak!.count} 次，持续 ${formatDuration(now - e.streak!.start)}${e.streak!.woke ? '' : '（未唤醒）'}`)
    const back = state.recoveries.filter(r => r.recoveredAt >= since).map(r =>
        `- ${r.name} (${r.automationId}): 已恢复（失败 ${r.count} 次，持续 ${formatDuration(r.recoveredAt - r.start)}）`)
    return [...open, ...back]
}

/** The brief's fault lines from the raw state file field: open streaks + recoveries of the last 24 h. */
export function briefFaultLines(raw: unknown, now: number): string[] {
    return faultBriefLines(parseFaultState(raw), now - 24 * 60 * 60_000, now)
}
