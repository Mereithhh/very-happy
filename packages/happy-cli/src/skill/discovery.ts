/**
 * B-917: the only always-on line about Very Happy's own capabilities. It is
 * injected into every managed Claude system prompt, the first Codex turn and the
 * first ACP (pi / gemini) prompt, replacing the narrower B-575 todo line. Keep
 * it constant across releases (no version, date or machine data): any change
 * invalidates the prompt cache prefix of every new session. Pinned by test.
 */
export const VERY_HAPPY_DISCOVERY = 'To operate Very Happy (sessions, browser, terminals, projects, teams, orgs, rooms, context, automations, Issues, todos, accounts, machines, sharing, notifications, settings), run `very-happy skill` then `very-happy skill <area>` (web tabs: `very-happy skill browser`); for My todos run `very-happy todo skill`. Do not confuse account todos with your plan; restricted team workers must not bypass their scope.';

/**
 * Delegated or read-only org Bot sessions run on behalf of colleagues or under a
 * restricted sandbox/MCP policy. They must not receive personal-session prompts
 * such as `change_title`, `very-happy skill` discovery, or personal project hints.
 */
export function isOrgPersonalPromptSuppressed(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.VH_ORG_READONLY === '1' || env.VH_ORG_DELEGATED === '1';
}
