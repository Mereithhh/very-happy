import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { useTranslation } from '@/i18n/useTranslation';
import { useAllMachines, useAllSessions } from '@/sync/storage';
import { useTerminalSessions } from '@/sync/terminalSessions';
import { getUsageForPeriod, type UsageDataPoint, type UsageReportPoint } from '@/sync/apiUsage';
import {
  buildUsageDashboard,
  formatCompactTokens,
  usagePeriodRange,
  type UsagePeriod,
  type UsageTimelineBucket,
} from '@/sync/usageDashboard';
import { AgentGlyph } from '@/screens/session/AgentChip';
import { agentKindOf } from '@/screens/session/agentIdentity';
import { OrbitLoader } from '@/ui';
import { SettingsHeader, SettingsPage } from './SettingsLayout';
import './usageSettings.css';

const KNOWN_USAGE_AGENTS = new Set(['claude', 'codex', 'agy', 'pi', 'dsh', 'gemini', 'openclaw', 'opencode', 'acp', 'unknown']);
const KNOWN_USAGE_KINDS = new Set(['input', 'output', 'cache_read', 'cache_creation', 'reasoning']);

function agentToneClass(key: string): string {
  switch (key) {
    case 'claude':
    case 'codex':
    case 'agy':
    case 'pi':
    case 'gemini':
    case 'dsh':
      return `usg-tone--${key}`;
    default:
      return 'usg-tone--other';
  }
}

function kindToneClass(key: string): string {
  switch (key) {
    case 'output':
    case 'input':
    case 'cache_creation':
    case 'cache_read':
      return `usg-kind--${key}`;
    default:
      return 'usg-kind--other';
  }
}

function formatBucketLabel(timestampSec: number, period: UsagePeriod): string {
  const d = new Date(timestampSec * 1000);
  if (period === 'today') {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatSessionDate(timestampSec: number): string {
  const d = new Date(timestampSec * 1000);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatSharePercent(share: number): string {
  const pct = share * 100;
  if (pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct >= 10) return `${Math.round(pct)}%`;
  return `${pct.toFixed(1)}%`;
}

function formatCost(cost: number): string {
  if (cost >= 100) return `$${cost.toFixed(0)}`;
  if (cost >= 10) return `$${cost.toFixed(1)}`;
  return `$${cost.toFixed(2)}`;
}

/** Nice round Y-axis ceiling so grid ticks read cleanly (e.g. 500M, 1.0B). */
function niceAxisCeiling(maxValue: number): number {
  if (maxValue <= 0) return 0;
  const magnitude = Math.pow(10, Math.floor(Math.log10(maxValue)));
  const normalized = maxValue / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

export function UsageSettings() {
  const { t } = useTranslation();
  const { credentials } = useAuth();
  const navigate = useNavigate();
  const [period, setPeriod] = useState<UsagePeriod>('7days');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [windowAnchorMs, setWindowAnchorMs] = useState(() => Date.now());
  const [data, setData] = useState<UsageDataPoint[] | null>(null);
  const [reports, setReports] = useState<UsageReportPoint[] | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [hoveredBucket, setHoveredBucket] = useState<number | null>(null);
  const [pinnedBucket, setPinnedBucket] = useState<number | null>(null);
  const [focusedAgent, setFocusedAgent] = useState<string | null>(null);

  const sessions = useAllSessions();
  const machines = useAllMachines({ includeOffline: true });
  const liveTerminals = useTerminalSessions((state) => state.terminals);

  useEffect(() => {
    let cancelled = false;
    if (!credentials) return;
    const nowMs = Date.now();
    setWindowAnchorMs(nowMs);
    setHoveredBucket(null);
    setPinnedBucket(null);
    setFocusedAgent(null);
    setLoading(true);
    setError(false);
    getUsageForPeriod(credentials, period, undefined, nowMs)
      .then((res) => {
        if (!cancelled) {
          setData(res.usage);
          setReports(res.reports);
        }
      })
      .catch(() => {
        if (!cancelled) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [credentials, period, reloadNonce]);

  const { startMs, endMs } = useMemo(() => usagePeriodRange(period, windowAnchorMs), [period, windowAnchorMs]);
  const terminalFacts = useMemo(() => {
    const closed = machines.flatMap((machine) => (
      Array.isArray(machine.daemonState?.closedTerminals)
        ? machine.daemonState.closedTerminals.map((terminal: { id: string; createdAt?: number; closedAt?: number }) => ({
            ...terminal,
            id: `${machine.id}:${terminal.id}`,
          }))
        : []
    ));
    return [
      ...liveTerminals.map((terminal) => ({ ...terminal, id: `${terminal.machineId}:${terminal.id}` })),
      ...closed,
    ];
  }, [liveTerminals, machines]);

  const dashboard = useMemo(() => (data ? buildUsageDashboard({
    usage: data,
    reports,
    sessions,
    terminals: terminalFacts,
    startMs,
    endMs,
    period,
  }) : null), [data, reports, sessions, terminalFacts, startMs, endMs, period]);

  const periods: { key: UsagePeriod; label: string }[] = [
    { key: 'today', label: t('usage.today') },
    { key: '7days', label: t('usage.last7Days') },
    { key: '30days', label: t('usage.last30Days') },
  ];

  const agentDisplayName = (key: string): string => (
    KNOWN_USAGE_AGENTS.has(key) ? (t as any)(`usage.agents.${key}`) : key
  );
  const kindDisplayName = (key: string): string => (
    KNOWN_USAGE_KINDS.has(key) ? (t as any)(`usage.kinds.${key}`) : key.replace(/_/g, ' ')
  );

  const timeline = dashboard?.timeline ?? [];
  const rawMax = timeline.reduce((max, b) => Math.max(max, b.tokens), 0);
  const yCeiling = niceAxisCeiling(rawMax);
  const activeIndex = hoveredBucket ?? pinnedBucket;
  const activeBucket: UsageTimelineBucket | null = activeIndex !== null && timeline[activeIndex]
    ? timeline[activeIndex]
    : null;

  const firstBucket = timeline[0];
  const midBucket = timeline.length >= 3 ? timeline[Math.floor((timeline.length - 1) / 2)] : null;
  const lastBucket = timeline.length > 1 ? timeline[timeline.length - 1] : null;

  const agentOrder = useMemo(() => (
    (dashboard?.agents ?? []).filter((a) => a.tokens > 0).map((a) => a.key)
  ), [dashboard]);
  const maxAgentTokens = dashboard?.agents.reduce((max, row) => Math.max(max, row.tokens), 0) ?? 0;
  const maxSessionTokens = dashboard?.topSessions[0]?.tokens ?? 0;

  const additiveKinds = useMemo(() => (
    (dashboard?.tokenKinds ?? []).filter((k) => !k.isSubset)
  ), [dashboard]);
  const subsetKinds = useMemo(() => (
    (dashboard?.tokenKinds ?? []).filter((k) => k.isSubset)
  ), [dashboard]);

  const costDetail = dashboard?.costCoverage === 'partial'
    ? t('usage.estimatedCostPartial')
    : dashboard?.costCoverage === 'full'
      ? t('usage.estimatedCost')
      : t('usage.costUnavailable');

  const activeBucketAgents = activeBucket
    ? Object.entries(activeBucket.byAgent)
        .filter(([, tokens]) => tokens > 0)
        .sort((a, b) => b[1] - a[1])
    : [];

  return (
    <SettingsPage>
      <div className="set-usage-header">
        <SettingsHeader
          title={t('settings.usage')}
          subtitle={t('settings.usageSubtitle')}
          right={
            <div className="vh-segmented usg-period" role="group" aria-label={t('usage.periodSelector')}>
              {periods.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  aria-pressed={period === p.key}
                  onClick={() => setPeriod(p.key)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          }
        />
      </div>

      {loading ? (
        <div className="set-center">
          <OrbitLoader size="compact" label={t('common.loading')} />
        </div>
      ) : error || !dashboard ? (
        <div className="vh-panel usg-error">
          <span className="usg-error__text">{error ? t('usage.loadError') : t('usage.noData')}</span>
          <button
            type="button"
            className="usg-retry"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            {t('usage.retry')}
          </button>
        </div>
      ) : (
        <div className="usg-stack">
          {/* 1. Unified Hero Ledger Strip (1-Border Rule: one .vh-panel, hairline dividers) */}
          <section className="vh-panel usg-ledger" aria-label={t('usage.summary')}>
            <div className="usg-kpi usg-kpi--hero">
              <div className="usg-kpi__top">
                <span className="usg-kpi__label">{t('usage.totalTokens')}</span>
                {dashboard.cacheHitRate !== null && (
                  <span className="vh-pill usg-kpi__pill">
                    {t('usage.cacheHit', { percent: formatSharePercent(dashboard.cacheHitRate) })}
                  </span>
                )}
              </div>
              <span className="usg-kpi__value usg-kpi__value--hero">
                {formatCompactTokens(dashboard.totalTokens)}
              </span>
              <span className="usg-kpi__sub">
                {dashboard.totalTokens > 0 ? t('usage.reportedUsage') : t('usage.notReported')}
              </span>
            </div>

            <div className="usg-kpi">
              <span className="usg-kpi__label">{t('usage.totalCost')}</span>
              <span className="usg-kpi__value">
                {dashboard.costKnown ? `$${dashboard.totalCost.toFixed(2)}` : '—'}
              </span>
              <span className="usg-kpi__sub">{costDetail}</span>
            </div>

            <div className="usg-kpi">
              <span className="usg-kpi__label">{t('usage.chatSessions')}</span>
              <span className="usg-kpi__value">{dashboard.structuredSessions}</span>
              <span className="usg-kpi__sub">{t('usage.inSelectedPeriod')}</span>
            </div>

            <div className="usg-kpi">
              <span className="usg-kpi__label">{t('usage.terminalSessions')}</span>
              <span className="usg-kpi__value">{dashboard.terminalSessions}</span>
              <span className="usg-kpi__sub">{t('usage.visibleTerminals')}</span>
            </div>
          </section>

          {/* 2. Stacked Activity Timeline */}
          <section className="vh-panel usg-card" aria-label={t('usage.usageOverTime')}>
            <div className="vh-panel-head usg-card__head">
              <div className="usg-card__title-wrap">
                <h2 className="usg-card__title">{t('usage.usageOverTime')}</h2>
                {agentOrder.length > 0 && (
                  <div className="usg-legend" aria-hidden="true">
                    {agentOrder.map((key) => (
                      <span
                        key={key}
                        className={`usg-legend__item ${agentToneClass(key)}${focusedAgent && focusedAgent !== key ? ' is-dim' : ''}`}
                      >
                        <span className="usg-swatch" />
                        <span>{agentDisplayName(key)}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="usg-card__readout">
                {activeBucket ? (
                  <span>
                    {t('usage.bucketTooltip', {
                      time: formatBucketLabel(activeBucket.timestamp, period),
                      tokens: formatCompactTokens(activeBucket.tokens),
                      sessions: activeBucket.sessions,
                    })}
                  </span>
                ) : dashboard.peakBucket ? (
                  <span className="usg-card__peak">
                    {t('usage.peakSummary', {
                      time: formatBucketLabel(dashboard.peakBucket.timestamp, period),
                      tokens: formatCompactTokens(dashboard.peakBucket.tokens),
                    })}
                  </span>
                ) : null}
              </div>
            </div>

            {activeBucket && activeBucketAgents.length > 1 && (
              <div className="usg-bucket-chips">
                {activeBucketAgents.map(([key, tokens]) => (
                  <span key={key} className={`vh-pill usg-bucket-chip ${agentToneClass(key)}`}>
                    <span className="usg-swatch" />
                    <span>{agentDisplayName(key)}</span>
                    <span className="usg-num">{formatCompactTokens(tokens)}</span>
                  </span>
                ))}
              </div>
            )}

            <div className="usg-chart-wrap">
              <div className="usg-chart-grid">
                <div className="usg-yaxis" aria-hidden="true">
                  <span>{yCeiling > 0 ? formatCompactTokens(yCeiling) : ''}</span>
                  <span>{yCeiling > 0 ? formatCompactTokens(yCeiling / 2) : ''}</span>
                  <span>0</span>
                </div>
                <div
                  className="usg-plot"
                  onMouseLeave={() => setHoveredBucket(null)}
                >
                  <div className="usg-gridlines" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="usg-bars">
                    {timeline.map((bucket, i) => {
                      const heightPct = yCeiling > 0 && bucket.tokens > 0
                        ? Math.max(3, (bucket.tokens / yCeiling) * 100)
                        : 0;
                      const tooltip = t('usage.bucketTooltip', {
                        time: formatBucketLabel(bucket.timestamp, period),
                        tokens: formatCompactTokens(bucket.tokens),
                        sessions: bucket.sessions,
                      });
                      const isActive = activeIndex === i;
                      const segments = agentOrder
                        .map((agent) => ({ agent, tokens: bucket.byAgent[agent] ?? 0 }))
                        .filter((s) => s.tokens > 0);
                      const fallbackOnly = segments.length === 0 && bucket.tokens > 0;

                      return (
                        <button
                          key={bucket.timestamp}
                          type="button"
                          className={`usg-bar-col${isActive ? ' is-active' : ''}`}
                          title={tooltip}
                          aria-label={tooltip}
                          aria-pressed={pinnedBucket === i}
                          onMouseEnter={() => setHoveredBucket(i)}
                          onFocus={() => setHoveredBucket(i)}
                          onBlur={() => setHoveredBucket(null)}
                          onClick={() => setPinnedBucket((prev) => (prev === i ? null : i))}
                        >
                          {bucket.tokens > 0 ? (
                            <span className="usg-bar-stack" style={{ height: `${heightPct}%` }}>
                              {fallbackOnly ? (
                                <span className="usg-bar-seg usg-tone--other" style={{ flexGrow: bucket.tokens }} />
                              ) : (
                                segments.map((seg) => (
                                  <span
                                    key={seg.agent}
                                    className={`usg-bar-seg ${agentToneClass(seg.agent)}${focusedAgent && focusedAgent !== seg.agent ? ' is-dim' : ''}`}
                                    style={{ flexGrow: seg.tokens }}
                                  />
                                ))
                              )}
                            </span>
                          ) : (
                            <span className="usg-bar-empty" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="usg-xaxis">
                <span>{firstBucket ? formatBucketLabel(firstBucket.timestamp, period) : t('usage.periodStart')}</span>
                {midBucket && <span>{formatBucketLabel(midBucket.timestamp, period)}</span>}
                <span>
                  {lastBucket
                    ? (period === 'today' ? t('usage.now') : formatBucketLabel(lastBucket.timestamp, period))
                    : t('usage.now')}
                </span>
              </div>

              {dashboard.totalTokens === 0 && (
                <div className="usg-empty">{t('usage.noTokensInPeriod')}</div>
              )}
            </div>
          </section>

          {/* 3. Two-Column Analytical Breakdown: By Agent & Token Composition */}
          <div className="usg-grid">
            <section className="vh-panel usg-card" aria-label={t('usage.byAgent')}>
              <div className="vh-panel-head usg-card__head">
                <h2 className="usg-card__title">{t('usage.byAgent')}</h2>
                <span className="usg-card__meta">
                  {t('usage.sessionsCount', { count: dashboard.structuredSessions })}
                </span>
              </div>

              {dashboard.agents.length === 0 ? (
                <div className="usg-empty">{t('usage.noAgentsInPeriod')}</div>
              ) : (
                <div className="usg-agents" onMouseLeave={() => setFocusedAgent(null)}>
                  {dashboard.agents.map((row) => {
                    const barWidth = maxAgentTokens > 0 && row.tokens > 0
                      ? Math.max(3, (row.tokens / maxAgentTokens) * 100)
                      : 0;
                    const kind = agentKindOf(row.key);
                    return (
                      <div
                        key={row.key}
                        className={`usg-agent ${agentToneClass(row.key)}${focusedAgent && focusedAgent !== row.key ? ' is-dim' : ''}`}
                        onMouseEnter={() => { if (row.tokens > 0) setFocusedAgent(row.key); }}
                      >
                        <div className="usg-agent__row">
                          <div className="usg-agent__id">
                            <span className="usg-agent__badge" aria-hidden="true">
                              <AgentGlyph kind={kind} size={13} />
                            </span>
                            <div className="usg-agent__titles">
                              <span className="usg-agent__name">{agentDisplayName(row.key)}</span>
                              <span className="usg-agent__sub">
                                {t('usage.sessionsCount', { count: row.sessions })}
                                {row.cost !== undefined ? ` · ~${formatCost(row.cost)}` : ''}
                              </span>
                            </div>
                          </div>
                          <div className="usg-agent__stats">
                            <span className="usg-agent__tokens">{formatCompactTokens(row.tokens)}</span>
                            {dashboard.totalTokens > 0 && row.tokens > 0 && (
                              <span className="usg-agent__share">{formatSharePercent(row.share)}</span>
                            )}
                          </div>
                        </div>
                        <div className="usg-track" aria-hidden="true">
                          <span className="usg-track__fill" style={{ width: `${barWidth}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="vh-panel usg-card" aria-label={t('usage.byKind')}>
              <div className="vh-panel-head usg-card__head">
                <h2 className="usg-card__title">{t('usage.byKind')}</h2>
                {dashboard.cacheHitRate !== null && (
                  <span className="vh-pill">
                    {t('usage.cacheHit', { percent: formatSharePercent(dashboard.cacheHitRate) })}
                  </span>
                )}
              </div>

              {dashboard.tokenKinds.length === 0 ? (
                <div className="usg-empty">{t('usage.noTokensInPeriod')}</div>
              ) : (
                <div className="usg-comp">
                  {additiveKinds.length > 0 && (
                    <div className="usg-comp-bar" aria-hidden="true">
                      {additiveKinds.map((item) => (
                        <span
                          key={item.key}
                          className={`usg-comp-seg ${kindToneClass(item.key)}`}
                          style={{ flexGrow: Math.max(item.tokens, dashboard.totalTokens * 0.012) }}
                        />
                      ))}
                    </div>
                  )}

                  <div className="usg-kind-list">
                    {additiveKinds.map((item) => (
                      <div key={item.key} className={`usg-kind-row ${kindToneClass(item.key)}`}>
                        <span className="usg-kind-row__left">
                          <span className="usg-kind-dot" aria-hidden="true" />
                          <span className="usg-kind-row__name">{kindDisplayName(item.key)}</span>
                        </span>
                        <span className="usg-kind-row__right">
                          <span className="usg-kind-row__val">{formatCompactTokens(item.tokens)}</span>
                          <span className="usg-kind-row__pct">{formatSharePercent(item.share)}</span>
                        </span>
                      </div>
                    ))}
                  </div>

                  {subsetKinds.length > 0 && (
                    <div className="usg-kind-subsets">
                      {subsetKinds.map((item) => (
                        <div key={item.key} className="usg-kind-subset">
                          <span className="usg-kind-subset__name">
                            {kindDisplayName(item.key)}
                            <span className="usg-kind-subset__note">{t('usage.subsetOfOutput')}</span>
                          </span>
                          <span className="usg-kind-row__val">{formatCompactTokens(item.tokens)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* 4. Top Sessions in Period (clickable to inspect directly) */}
          {dashboard.topSessions.length > 0 && (
            <section className="vh-panel usg-card" aria-label={t('usage.topSessions')}>
              <div className="vh-panel-head usg-card__head">
                <h2 className="usg-card__title">{t('usage.topSessions')}</h2>
                <span className="usg-card__meta">
                  {t('usage.topSessionsCount', { count: dashboard.topSessions.length })}
                </span>
              </div>
              <div className="usg-sessions">
                {dashboard.topSessions.map((item) => {
                  const title = item.title || t('usage.untitledSession');
                  const widthPct = maxSessionTokens > 0 ? Math.max(3, (item.tokens / maxSessionTokens) * 100) : 0;
                  return (
                    <button
                      key={item.sessionId}
                      type="button"
                      className={`usg-session-row ${agentToneClass(item.agent)}`}
                      aria-label={t('usage.openSession', { title })}
                      onClick={() => navigate(`/session/${item.sessionId}`)}
                    >
                      <span className="usg-agent__badge" aria-hidden="true">
                        <AgentGlyph kind={agentKindOf(item.agent)} size={13} />
                      </span>
                      <span className="usg-session-row__body">
                        <span className="usg-session-row__title">{title}</span>
                        <span className="usg-session-row__meta">
                          <span>{agentDisplayName(item.agent)}</span>
                          <span>·</span>
                          <span>{formatSessionDate(item.timestamp)}</span>
                          {item.cost !== undefined && (
                            <>
                              <span>·</span>
                              <span>~{formatCost(item.cost)}</span>
                            </>
                          )}
                        </span>
                      </span>
                      <span className="usg-session-row__right">
                        <span className="usg-session-row__tokens">{formatCompactTokens(item.tokens)}</span>
                        <span className="usg-session-row__bar" aria-hidden="true">
                          <span style={{ width: `${widthPct}%` }} />
                        </span>
                      </span>
                      <ChevronRight size={14} className="usg-session-row__chev" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </SettingsPage>
  );
}
