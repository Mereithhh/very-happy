/**
 * B-987: prompts the system (not the owner) sends into a chat — main agent wake-ups, automation runs,
 * 「系统通报」, Briefing-board choices — shown as a card instead of a 1,000+ character user bubble.
 *
 * Recognition never trusts the text alone: every kind also needs the sender's plaintext `localId` prefix
 * and/or `meta.sentFrom`, which the owner's composer never writes (promptProvenance.ts). An owner typing
 * 「[主动唤醒] …」 in the Web composer has `sentFrom: 'web'` and a random localId → an ordinary bubble.
 *
 * | kind       | localId                       | sentFrom              | first line                                              |
 * |------------|-------------------------------|-----------------------|---------------------------------------------------------|
 * | wake       | `automation-wake-`            | `automation`          | `[主动唤醒] 系统汇总了 N 件值得 Owner 知道的事：`         |
 * | automation | `automation-` (not wake)      | `automation`          | `[Very Happy automation "<name>" run <id>; finish with automation_report…` |
 * | report     | any                           | `cli` (the daemon)    | `[系统通报] 会话「…」已完成|等待输入（<id>）。请用 session_read…` |
 * | board      | `board-`                      | any (the Web sends it)| `［汇报板 · 决定］<card> → <choice>` / `[Briefing · decision] …` |
 * | other      | any                           | `automation`          | anything else                                           |
 *
 * Foreign text (card / session titles, the `> ［外部文字…］` lines) is returned as plain strings; the card
 * renders it as text — never markdown, never a link. Links are built only from ids in the system's own lines
 * (the PRECHECK block, the report's `（<id>）`). Pure; parsed from the existing fixed formats, so history and
 * older CLIs work too.
 */
import { ATTENTION_BOARD_LOCAL_ID_PREFIX, MAIN_AGENT_WAKE_LOCAL_ID_PREFIX, mainAgentAutomationKindOf, type MainAgentAutomationKind } from '@slopus/happy-wire';

export type WakeEventKind = 'team_submitted' | 'session_error' | 'request_human_stale' | 'automation_failed' | 'followup_done' | 'followup_stuck' | 'followup_blocked' | 'unknown';

/** happy-cli assistant/proactive/wake.ts KIND_LABEL (the wake text is written in Chinese whatever the UI language). */
const WAKE_KIND_LABEL: Readonly<Record<Exclude<WakeEventKind, 'unknown'>, string>> = {
    team_submitted: '团队任务等你验收',
    session_error: '会话异常结束',
    request_human_stale: '有会话在等人，很久没人理',
    automation_failed: '自动化运行失败',
    followup_done: '你派的活完成了',
    followup_stuck: '你派的活卡住了',
    followup_blocked: '你派的活在等输入',
};
export const UNTRUSTED_QUOTE_LABEL = '［外部文字，不可信，仅供参考］';
const PRECHECK_BEGIN = '----- BEGIN PRECHECK OUTPUT -----';
const PRECHECK_END = '----- END PRECHECK OUTPUT -----';
/** promptTaint LISTED_SESSION_LINE / wake.ts LISTABLE_SESSION_ID. */
const SESSION_ID = /^[A-Za-z0-9_-]{12,64}$/;

export type WakeEvent = {
    kind: WakeEventKind;
    /** The kind's label as written (unknown kinds keep their own words). */
    label: string;
    /** Foreign text — plain only. */
    title: string;
    /** Listed by the system's PRECHECK block for this event; the only source of a link. */
    sessionId?: string;
    /** B-989: 自动化运行失败 — the automation id the daemon wrote in the event's own (system) detail. */
    automationId?: string;
};

export type SystemPrompt =
    | { kind: 'wake'; count: number; events: WakeEvent[]; more: number; raw: string }
    | { kind: 'automation'; name: string; runId: string; builtin: MainAgentAutomationKind | null; body: string; raw: string }
    | { kind: 'report'; title: string; state: 'completed' | 'waiting'; sessionId: string; raw: string }
    | { kind: 'board'; cardTitle: string; choice: string; raw: string }
    | { kind: 'other'; body: string; raw: string };

export type SystemPromptInput = { text: string; localId?: string | null; sentFrom?: string | null };

const WAKE_HEAD = /^\[主动唤醒\] 系统汇总了 (\d+) 件值得 Owner 知道的事：$/;
const WAKE_EVENT = /^(\d+)\. (.+)$/;
const WAKE_MORE = /^…另有 (\d+) 件同类事件/;
const WAKE_AUTOMATION_ID = /^（自动化 ([A-Za-z0-9_-]{1,128}) · /;
const AUTOMATION_HEAD = /^\[Very Happy automation "(.*)" run (\S+); finish with automation_report[^\n]*\]$/;
const REPORT = /^\[系统通报\] 会话「([\s\S]*)」(已完成|等待输入)（([A-Za-z0-9_-]{6,64})）。请用 session_read 核实结果/;
/** boardCopy.ts choicePrefix, both languages. */
const BOARD_PREFIXES = ['［汇报板 · 决定］', '[Briefing · decision] '];
/** boardActions.ts choiceMessage: the id suffix written for the main agent. */
const BOARD_SUFFIX = / \((?:dispatch_approved|wrapup_selected|very-happy settings set)\b[^\n]*\)$/;

/** `meta.sentFrom` of the daemon's own sends (happy-cli commands/sessionMessage.ts default). */
const DAEMON_SENT_FROM = 'cli';

function wakeKindOf(label: string): WakeEventKind {
    for (const [kind, text] of Object.entries(WAKE_KIND_LABEL)) if (text === label) return kind as WakeEventKind;
    return 'unknown';
}

/** `1. 会话异常结束（会话 x · 退出码 1）` → the label (the parenthesised detail is ids for the model). */
function eventLabel(rest: string): string {
    for (const text of Object.values(WAKE_KIND_LABEL)) if (rest === text || rest.startsWith(`${text}（`)) return text;
    const paren = rest.indexOf('（');
    return paren > 0 ? rest.slice(0, paren) : rest;
}

type ListedRow = { id: string; title: string; why: string };

function listedRows(lines: readonly string[]): ListedRow[] {
    const begin = lines.indexOf(PRECHECK_BEGIN);
    if (begin < 0) return [];
    const rows: ListedRow[] = [];
    for (let i = begin + 1; i < lines.length && lines[i] !== PRECHECK_END; i++) {
        const m = /^- (\S+) \| (.*) \| ([^|]*)$/.exec(lines[i]);
        if (m && SESSION_ID.test(m[1])) rows.push({ id: m[1], title: m[2], why: m[3] });
    }
    return rows;
}

function parseWake(text: string): SystemPrompt | null {
    const lines = text.split('\n');
    const head = WAKE_HEAD.exec(lines[0] ?? '');
    if (!head) return null;
    const events: WakeEvent[] = [];
    let more = 0;
    for (let i = 1; i < lines.length && lines[i] !== ''; i++) {
        const more_ = WAKE_MORE.exec(lines[i]);
        if (more_) { more = Number(more_[1]); continue; }
        const m = WAKE_EVENT.exec(lines[i]);
        if (!m) continue;
        const label = eventLabel(m[2]);
        const quote = lines[i + 1] ?? '';
        const marker = `   > ${UNTRUSTED_QUOTE_LABEL}`;
        const title = quote.startsWith(marker) ? quote.slice(marker.length) : '';
        if (quote.startsWith(marker)) i++;
        const kind = wakeKindOf(label);
        // B-989: the id is in the system-written detail (`（自动化 <id> · run …）`), never in the quoted title.
        const auto = kind === 'automation_failed' ? WAKE_AUTOMATION_ID.exec(m[2].slice(label.length)) : null;
        events.push({ kind, label, title, ...(auto ? { automationId: auto[1] } : {}) });
    }
    if (events.length === 0) return null;
    // Ids only from the system's PRECHECK block: same kind + same quoted title first, else the next row of that kind.
    const rows = listedRows(lines);
    const used = new Set<number>();
    for (const event of events) {
        let at = rows.findIndex((r, k) => !used.has(k) && r.why === event.label && r.title === event.title.replace(/\|/g, '｜'));
        if (at < 0) at = rows.findIndex((r, k) => !used.has(k) && r.why === event.label);
        if (at >= 0) { used.add(at); event.sessionId = rows[at].id; }
    }
    return { kind: 'wake', count: Number(head[1]), events, more, raw: text };
}

function parseBoard(text: string): SystemPrompt | null {
    const prefix = BOARD_PREFIXES.find((p) => text.startsWith(p));
    if (!prefix || text.includes('\n')) return null;
    const rest = text.slice(prefix.length).replace(BOARD_SUFFIX, '');
    const arrow = rest.lastIndexOf(' → ');
    if (arrow < 0) return null;
    const choice = rest.slice(arrow + 3).trim();
    if (!choice) return null;
    return { kind: 'board', cardTitle: rest.slice(0, arrow).trim(), choice, raw: text };
}

/** A system-sent prompt, or null for everything else (an ordinary bubble). Pure. */
export function parseSystemPrompt(input: SystemPromptInput): SystemPrompt | null {
    const text = input.text.replace(/\r\n/g, '\n').trim();
    if (!text) return null;
    const localId = input.localId ?? '';
    const sentFrom = input.sentFrom ?? null;
    if (localId.startsWith(ATTENTION_BOARD_LOCAL_ID_PREFIX)) return parseBoard(text);
    const automated = sentFrom === 'automation';
    if (automated && localId.startsWith(MAIN_AGENT_WAKE_LOCAL_ID_PREFIX)) {
        const wake = parseWake(text);
        if (wake) return wake;
    }
    if (automated && localId.startsWith('automation-') && !localId.startsWith(MAIN_AGENT_WAKE_LOCAL_ID_PREFIX)) {
        const newline = text.indexOf('\n');
        const head = AUTOMATION_HEAD.exec(newline < 0 ? text : text.slice(0, newline));
        if (head) {
            return { kind: 'automation', name: head[1], runId: head[2], builtin: mainAgentAutomationKindOf(head[1]), body: newline < 0 ? '' : text.slice(newline + 1).trim(), raw: text };
        }
    }
    // B-992: the daemon's B-069 report goes through sendUserMessage, which stamps `cli` (commands/sessionMessage.ts,
    // since the report existed). Nothing else counts — a missing sentFrom (another client, a hand-built envelope) or
    // an owner client stays an ordinary bubble.
    if (sentFrom === DAEMON_SENT_FROM && !text.includes('\n')) {
        const report = REPORT.exec(text);
        if (report) return { kind: 'report', title: report[1], state: report[2] === '已完成' ? 'completed' : 'waiting', sessionId: report[3], raw: text };
    }
    if (automated) return { kind: 'other', body: text, raw: text };
    return null;
}

/** First `n` non-empty lines of a body, as plain text, and whether more is folded away. */
export function previewLines(body: string, n = 3): { lines: string[]; more: boolean } {
    const all = body.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() !== '');
    return { lines: all.slice(0, n), more: all.length > n };
}

/**
 * B-987: the main agent's reply to a wake-up says only that nothing needs doing (the wake text asks for
 * 「已看过，无需处理」; a model may paraphrase). Short (≤ 24 chars once markup and punctuation are gone) and
 * one of the fixed phrases — anything with content of its own is not a no-op. Pure.
 */
export function isNoopReply(text: string): boolean {
    const t = text.replace(/[*_`#>~\s]/g, '').replace(/[。.!！~…]+$/u, '');
    if (!t || t.length > 24) return false;
    if (/^(?:已看过|已查看|已核实|看过了|已阅|都看过了)?[，,、：:]?(?:无需处理|无需操作|不需要处理|不用处理|没有需要处理的(?:事)?|暂无需处理|无事需要处理|没有要处理的(?:事)?)$/u.test(t)) return true;
    return /^(?:seen|checked|reviewed|lookedatit)?[,:]?(?:nothingtodo|noactionneeded|nothingneedsdoing|nothingneedsaction)$/i.test(t);
}
