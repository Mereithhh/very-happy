import type { SDKResultMessage } from '../sdk/types';

/**
 * Decide how a remote-mode turn closes from its SDK result frame.
 *
 * A turn is failed when the SDK says so structurally (`subtype !== 'success'`)
 * OR when it is a "successful" frame carrying `is_error: true` — the shape
 * Claude Code uses for API-level failures such as `authentication_failed`
 * (B-275) or rate limits. The session protocol mapper already marks such turns
 * failed for the web; closing them as completed here only produced a `done`
 * push for a turn the user sees as an error, so both paths now agree.
 */
/**
 * B-989: the text of a failed turn. `errors` → `result` → this turn's synthetic
 * assistant `API Error …` text → `API Error <api_error_status>` → `Turn failed`.
 * Never the `subtype`: `{subtype:'success', is_error:true}` (an upstream 429 after
 * its retries ran out, no result text) used to read as the error "success".
 */
export function claudeTurnErrorText(result: unknown, apiErrorText?: string | null): string {
    const frame = (result && typeof result === 'object' ? result : {}) as { errors?: unknown; result?: unknown; api_error_status?: unknown };
    const errors = Array.isArray(frame.errors) ? frame.errors.filter((e): e is string => typeof e === 'string' && !!e).join('\n').trim() : '';
    const status = typeof frame.api_error_status === 'number' && Number.isInteger(frame.api_error_status) ? frame.api_error_status : null;
    return errors
        || (typeof frame.result === 'string' ? frame.result.trim() : '')
        || (apiErrorText ?? '').trim()
        || (status !== null ? `API Error ${status}` : 'Turn failed');
}

export function applyClaudeResultLifecycle(
    result: SDKResultMessage | undefined,
    callbacks: {
        closeCompleted: () => void;
        closeFailed: (error: string) => void;
        onFailed: (error: string) => void;
        onCompleted: () => void;
    },
    /** B-989: this turn's synthetic assistant `API Error …` text, if any (turnFailure detector). */
    apiErrorText?: string | null,
): void {
    if (result && (result.subtype !== 'success' || result.is_error === true)) {
        const error = claudeTurnErrorText(result, apiErrorText);
        callbacks.closeFailed(error);
        callbacks.onFailed(error);
        return;
    }
    callbacks.closeCompleted();
    callbacks.onCompleted();
}
