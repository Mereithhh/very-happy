import { describe, expect, it } from 'vitest';
import { TEAM_MAX_PARALLEL, TeamActionRequestSchema } from './teams';

describe('B-986: team parallel task limit', () => {
    const request = (maxParallel: number) => TeamActionRequestSchema.safeParse({ requestId: 'r1', action: { type: 'set-defaults', defaults: { maxParallel } } });
    it('accepts up to 32, the team member limit, and refuses above it', () => {
        expect(TEAM_MAX_PARALLEL).toBe(32);
        expect(request(17).success).toBe(true);
        expect(request(32).success).toBe(true);
        expect(request(33).success).toBe(false);
        expect(request(0).success).toBe(false);
    });
});
