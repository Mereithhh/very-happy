import { AuthCredentials } from '@/auth/tokenStorage';
import { backoff } from '@/utils/time';
import { assertNotAuthFailure } from '@/auth/authLatch';
import { getServerUrl } from './serverConfig';
import { getHappyClientId } from './apiSocket';
import { usagePeriodRange, type UsagePeriod } from './usageDashboard';

export interface UsageDataPoint {
    timestamp: number;
    tokens: Record<string, number>;
    cost: Record<string, number>;
    reportCount: number;
}

export interface UsageReportPoint {
    key: string;
    sessionId: string | null;
    timestamp: number;
    tokens: Record<string, number>;
    cost: Record<string, number>;
}

export interface UsageQueryParams {
    sessionId?: string;
    startTime?: number; // Unix timestamp in seconds
    endTime?: number;   // Unix timestamp in seconds
    groupBy?: 'hour' | 'day';
    tzOffsetMinutes?: number;
}

export interface UsageResponse {
    usage: UsageDataPoint[];
    /** Added by B-211; absent on old servers. */
    reports?: UsageReportPoint[];
}

/**
 * Query usage data from the server
 */
export async function queryUsage(
    credentials: AuthCredentials,
    params: UsageQueryParams = {}
): Promise<UsageResponse> {
    const API_ENDPOINT = getServerUrl();
    
    return await backoff(async () => {
        const response = await fetch(`${API_ENDPOINT}/v1/usage/query`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
                'X-Happy-Client': getHappyClientId(),
            },
            body: JSON.stringify(params)
        });

        assertNotAuthFailure(response, 'apiUsage'); // B-490: 401/403 are never retried

        if (!response.ok) {
            if (response.status === 404 && params.sessionId) {
                throw new Error('Session not found');
            }
            throw new Error(`Failed to query usage: ${response.status}`);
        }

        const data = await response.json() as UsageResponse;
        return data;
    });
}

/**
 * Helper function to get usage for a specific time period
 */
export async function getUsageForPeriod(
    credentials: AuthCredentials,
    period: UsagePeriod,
    sessionId?: string,
    nowMs = Date.now(),
): Promise<UsageResponse> {
    const { startMs, endMs, groupBy } = usagePeriodRange(period, nowMs);
    return queryUsage(credentials, {
        sessionId,
        startTime: Math.floor(startMs / 1000),
        endTime: Math.floor(endMs / 1000),
        groupBy,
        tzOffsetMinutes: new Date(nowMs).getTimezoneOffset(),
    });
}

/**
 * Calculate total tokens and cost from usage data
 */

export { calculateTotals } from './usageTotals';
