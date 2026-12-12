/**
 * B-917: the only always-on line about Very Happy's own capabilities. It is
 * injected into every managed Claude system prompt, the first Codex turn and the
 * first ACP (pi / gemini) prompt, replacing the narrower B-575 todo line. Keep
 * it constant across releases (no version, date or machine data): any change
 * invalidates the prompt cache prefix of every new session. Pinned by test.
 */
export const VERY_HAPPY_DISCOVERY = 'To operate Very Happy (sessions, terminals, projects, teams, orgs, rooms, handoffs, global context, automations, Issues, My todos, accounts, machines, sharing, notifications, settings), run `very-happy skill` then `very-happy skill <area>`; for My todos run `very-happy todo skill`. Do not confuse account todos with your plan; restricted team workers must not bypass their scope.';
