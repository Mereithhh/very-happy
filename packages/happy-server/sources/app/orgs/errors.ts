export class OrgError extends Error {
    constructor(
        readonly code: string,
        readonly status = 400,
        readonly details?: Record<string, unknown>,
    ) {
        super(code);
        this.name = 'OrgError';
    }
}

export function requireOrg(condition: unknown, code: string, status = 400, details?: Record<string, unknown>): asserts condition {
    if (!condition) throw new OrgError(code, status, details);
}
