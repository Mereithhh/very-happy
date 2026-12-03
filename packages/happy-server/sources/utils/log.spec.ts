import { describe, expect, it } from 'vitest';
import { resolveLogLevel, shouldUsePrettyLogs } from './log';

describe('log configuration defaults', () => {
    it('defaults to info + JSON in production and debug + pretty in development', () => {
        expect(resolveLogLevel({ NODE_ENV: 'production' })).toBe('info');
        expect(shouldUsePrettyLogs({ NODE_ENV: 'production' })).toBe(false);
        expect(resolveLogLevel({ NODE_ENV: 'development' })).toBe('debug');
        expect(shouldUsePrettyLogs({ NODE_ENV: 'development' })).toBe(true);
    });

    it('honors explicit LOG_LEVEL and LOG_FORMAT overrides and ignores invalid LOG_LEVEL', () => {
        expect(resolveLogLevel({ NODE_ENV: 'production', LOG_LEVEL: 'warn' })).toBe('warn');
        expect(resolveLogLevel({ NODE_ENV: 'production', LOG_LEVEL: 'DEBUG' })).toBe('debug');
        expect(resolveLogLevel({ NODE_ENV: 'production', LOG_LEVEL: 'bogus' })).toBe('info');
        expect(shouldUsePrettyLogs({ NODE_ENV: 'production', LOG_FORMAT: 'pretty' })).toBe(true);
        expect(shouldUsePrettyLogs({ NODE_ENV: 'development', LOG_FORMAT: 'json' })).toBe(false);
    });
});
