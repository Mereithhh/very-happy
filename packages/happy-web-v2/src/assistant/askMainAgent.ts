/**
 * B-990 — 「交给主 agent」: one hand-over shape for every surface.
 *
 * A surface builds an `AskMainAgentRequest` (one default question + the ids it
 * is about) with the pure builders below; `askMainAgent` (mainAgentStore)
 * opens the main agent and puts the composed text in its composer. It is
 * NEVER sent automatically — the owner edits and sends it.
 *
 * The ids go into the text as a fixed `kind:id` list so the main agent can
 * look them up with its own tools (session_read, owner_board_list,
 * automation_runs, issue_get, team tools) instead of trusting a paraphrase.
 */

export type MainAgentRefKind = 'session' | 'board' | 'run' | 'issue' | 'team' | 'file';

export interface MainAgentRef {
    kind: MainAgentRefKind;
    id: string;
    label?: string;
}

export interface AskMainAgentRequest {
    prompt: string;
    refs: MainAgentRef[];
}

type Lang = 'zh' | 'en';
const langOf = (lang: string): Lang => (lang.startsWith('zh') ? 'zh' : 'en');

const KIND_LABEL: Record<Lang, Record<MainAgentRefKind, string>> = {
    zh: { session: '会话', board: '汇报板卡片', run: '自动化运行', issue: 'Issue', team: '团队', file: '文件' },
    en: { session: 'Session', board: 'Board card', run: 'Automation run', issue: 'Issue', team: 'Team', file: 'File' },
};

/** One line per ref, de-duplicated by kind + id; blank ids are dropped. */
export function normalizeRefs(refs: readonly MainAgentRef[]): MainAgentRef[] {
    const seen = new Set<string>();
    const out: MainAgentRef[] = [];
    for (const r of refs) {
        const id = r.id.trim();
        if (!id) continue;
        const k = `${r.kind}:${id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const label = r.label?.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
        out.push(label ? { kind: r.kind, id, label } : { kind: r.kind, id });
    }
    return out;
}

/** The composer text: the question, then 「引用：」 and one `kind:id` line per ref. */
export function formatAskText(req: AskMainAgentRequest, lang: string): string {
    const l = langOf(lang);
    const refs = normalizeRefs(req.refs);
    const prompt = req.prompt.trim();
    if (refs.length === 0) return prompt;
    const head = l === 'zh' ? '引用：' : 'References:';
    const lines = refs.map((r) => `- ${KIND_LABEL[l][r.kind]} ${r.kind}:${r.id}${r.label ? (l === 'zh' ? `（${r.label}）` : ` (${r.label})`) : ''}`);
    return `${prompt}\n\n${head}\n${lines.join('\n')}`;
}

/** An unsent composer draft is kept: the hand-over goes below it. */
export function mergeComposerDraft(existing: string, incoming: string): string {
    const cur = existing.trimEnd();
    if (!cur) return incoming;
    if (cur.includes(incoming.trim())) return existing;
    return `${cur}\n\n${incoming}`;
}

/** Error text for a prompt: first lines, capped; a bare result subtype (「success」) or empty falls back to the reason. */
export function shortError(error: string | null | undefined, fallback: string | null | undefined, max = 300): string | null {
    const raw = (error ?? '').trim();
    const text = raw && raw !== 'success' ? raw : (fallback ?? '').trim();
    if (!text) return null;
    const lines = text.split('\n').filter((s) => s.trim()).slice(0, 3).join('\n');
    return lines.length > max ? `${lines.slice(0, max)}…` : lines;
}

// ---------------------------------------------------------------------------
// Per-surface builders (pure; each surface's test pins its prompt + refs)
// ---------------------------------------------------------------------------

/** 汇报板卡片 ⋯ →「交给主 agent 处理」 */
export function askForBoardItem(item: { id: string; sessionId: string | null; title: string; kind: string }, lang: string): AskMainAgentRequest {
    const zh = langOf(lang) === 'zh';
    return {
        prompt: zh
            ? `帮我处理汇报板上这张卡片：「${item.title}」。先看清它在问什么；能直接处理的告诉我你打算怎么做，需要我拍板的把选项列给我。`
            : `Help me handle this board card: “${item.title}”. Work out what it is asking; tell me how you would handle what you can, and list the options for anything I must decide.`,
        refs: [
            { kind: 'board', id: item.id, label: item.title },
            ...(item.sessionId ? [{ kind: 'session' as const, id: item.sessionId }] : []),
        ],
    };
}

/** 自动化运行列表里失败的那一行 →「让主 agent 查」 */
export function askForFailedRun(run: { id: string; automationName: string; sessionId: string | null; error: string | null; attentionReason: string | null }, lang: string): AskMainAgentRequest {
    const zh = langOf(lang) === 'zh';
    const err = shortError(run.error, run.attentionReason);
    const prompt = zh
        ? `自动化「${run.automationName}」这次运行失败了，帮我查一下原因，告诉我要不要修、怎么修。${err ? `\n错误：${err}` : ''}`
        : `The automation “${run.automationName}” failed on this run. Find out why and tell me whether and how to fix it.${err ? `\nError: ${err}` : ''}`;
    return {
        prompt,
        refs: [
            { kind: 'run', id: run.id, label: run.automationName },
            ...(run.sessionId ? [{ kind: 'session' as const, id: run.sessionId }] : []),
        ],
    };
}

/** Issue 详情 →「交给主 agent 安排」 */
export function askForIssue(issue: { id: string; key: string; title: string }, lang: string): AskMainAgentRequest {
    const zh = langOf(lang) === 'zh';
    return {
        prompt: zh
            ? `帮我安排 ${issue.key}「${issue.title}」：看看该派给谁、在哪台机器做，先给我方案，我确认了再派。`
            : `Plan ${issue.key} “${issue.title}” for me: who should take it and on which machine. Show me the plan first; I will confirm before it is assigned.`,
        refs: [{ kind: 'issue', id: issue.id, label: issue.key }],
    };
}

/** 团队页头部 →「问主 agent 这个团队怎么样」 */
export function askForTeam(team: { id: string; name: string; leadSessionId?: string | null }, lang: string): AskMainAgentRequest {
    const zh = langOf(lang) === 'zh';
    return {
        prompt: zh
            ? `团队「${team.name}」现在怎么样？进展到哪、卡在哪、需不需要我催 Lead。`
            : `How is the team “${team.name}” doing? What is done, what is stuck, and should I nudge the lead?`,
        refs: [
            { kind: 'team', id: team.id, label: team.name },
            ...(team.leadSessionId ? [{ kind: 'session' as const, id: team.leadSessionId, label: zh ? 'Lead' : 'lead' }] : []),
        ],
    };
}

/** What a notification tap landed on, read from the route (`/session/:id`, `/teams/:id`, `/issues/:key`, `/automations/:id`). */
export function refsFromLandingPath(path: string): MainAgentRef[] {
    const seg = path.split('?')[0].split('#')[0].split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
    for (let i = 0; i < seg.length - 1; i++) {
        const [k, v] = [seg[i], seg[i + 1]];
        if (k === 'session') return [{ kind: 'session', id: v }];
        if (k === 'teams') return [{ kind: 'team', id: v }];
        if (k === 'issues') return [{ kind: 'issue', id: v }];
    }
    return [];
}

/** 从通知点进来的页面顶部 →「问主 agent 这是怎么回事」 */
export function askForNotification(landing: { path: string; title?: string | null; detail?: string | null }, lang: string): AskMainAgentRequest {
    const zh = langOf(lang) === 'zh';
    const what = [landing.title?.trim(), landing.detail?.trim()].filter(Boolean).join(zh ? '：' : ': ');
    return {
        prompt: zh
            ? `我刚从一条通知点进来${what ? `：「${what}」` : `（${landing.path}）`}。这是怎么回事，需要我做什么？`
            : `I just opened a notification${what ? `: “${what}”` : ` (${landing.path})`}. What is going on, and do I need to do anything?`,
        refs: refsFromLandingPath(landing.path),
    };
}

/**
 * 文件预览 →「交给主 agent」. `mainAgentMachineId` = the machine the main agent
 * runs on (null = unknown / not enabled). A file on another machine is spelled
 * out: the main agent cannot read it there and has to hand it to a session on
 * that machine (or ask).
 */
export function askForFile(file: { path: string; machineId: string; machineName: string; sessionId?: string | null }, mainAgentMachineId: string | null, lang: string): AskMainAgentRequest {
    const zh = langOf(lang) === 'zh';
    const elsewhere = !!mainAgentMachineId && mainAgentMachineId !== file.machineId;
    const base = zh
        ? `帮我看一下这个文件：${file.path}（在机器「${file.machineName}」上）。`
        : `Take a look at this file: ${file.path} (on the machine “${file.machineName}”).`;
    const note = elsewhere
        ? (zh
            ? `\n注意：这个文件在「${file.machineName}」上，不在你所在的机器上，你直接读不到；需要读内容的话，转派给那台机器上的会话，或者先问我。`
            : `\nNote: this file is on “${file.machineName}”, not on the machine you run on, so you cannot read it directly; hand it to a session on that machine, or ask me first.`)
        : '';
    return {
        prompt: base + note,
        refs: [
            { kind: 'file', id: file.path, label: `${file.machineName} · ${file.machineId}` },
            ...(file.sessionId ? [{ kind: 'session' as const, id: file.sessionId }] : []),
        ],
    };
}
