const MIN_CONVERSATION_WIDTH = 560;

// Matches the briefing pane's clamp in mainAgentPage.css.
export function canInlineMainAgentBriefing(pageWidth: number, desktop: boolean): boolean {
    const briefingWidth = Math.min(420, Math.max(320, pageWidth * 0.28));
    return desktop && pageWidth - briefingWidth >= MIN_CONVERSATION_WIDTH;
}
