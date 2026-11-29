/** B-991 (P2-2): Settings → Main agent — what shows before the main agent is enabled. */
/** Rows under 「高级」 that a search / ⌘K deep link can target (opening it reveals them). */
const ADVANCED_SETTING_IDS = ['mainAgent.startup', 'mainAgent.proactive', 'mainAgent.skillRoots', 'mainAgent.deniedTools', 'mainAgent.safety', 'mainAgent.automations'];

/** B-991 (P2-2): everything past the machine pick shows once enabled, or when 「高级」 is opened / deep-linked. */
export function mainAgentAdvancedVisible(input: { enabled: boolean; open: boolean; target: string | null; loading: boolean }): boolean {
    if (input.enabled || input.open) return true;
    if (input.target && ADVANCED_SETTING_IDS.includes(input.target)) return true;
    return false;
}
