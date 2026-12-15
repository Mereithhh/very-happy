import { isOrgBotSessionTags } from '@/utils/tags';

export type SidebarTagRow = {
  kind?: string;
  sessionId?: string;
  tags?: string[];
  share?: unknown;
  teamHistoryLink?: boolean;
};

/** A terminal can mirror a session id and carry tags without being a Bot conversation. */
export function isOrgBotRow(row: SidebarTagRow): boolean {
  const session = row.kind === undefined ? !!row.sessionId : row.kind === 'session';
  return session && !row.share && !row.teamHistoryLink && isOrgBotSessionTags(row.tags);
}
