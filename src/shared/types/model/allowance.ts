/** Account allowance is independent of token consumption and context capacity. */
export type AllowanceProvider = 'claude' | 'codex' | 'antigravity';
export type AllowanceFailureReason = 'collection-failed' | 'usage-permission' | 'rate-limited';
export interface AllowanceWindow {
  id: string;
  label: string;
  remainingPercent: number | null;
  resetAt: string | null;
  /** Provider model family, when this window applies only to that family. */
  modelFamily?: string;
}
export interface AllowanceSnapshot {
  provider: AllowanceProvider;
  source: 'claude-sdk-usage' | 'claude-oauth-usage' | 'claude-rate-limit-event' | 'codex-app-server';
  observedAt: string;
  windows: AllowanceWindow[];
}
export interface ModelAllowance {
  modelId: string;
  modelName?: string;
  policyModelIds?: string[];
  provider: string;
  /** Subscription meters apply to account plans, never local inference or API credit. */
  billing?: 'subscription' | 'api' | 'local';
  /** Ephemeral opaque group: models with this value share an account allowance. */
  accountGroup?: string;
  status: 'available' | 'unknown' | 'unavailable' | 'stale';
  observedAt: string | null;
  source: AllowanceSnapshot['source'] | null;
  windows: AllowanceWindow[];
  reason?: 'not-observed' | 'unsupported' | 'expired' | AllowanceFailureReason;
  refreshFailed?: boolean;
  retryAt?: string;
}
export interface WorkspaceAllowance {
  models: ModelAllowance[];
  observedAt: string;
  entities?: { flows: Record<string, string[]>; personas: Record<string, string[]> };
}

export const ALLOWANCE_MAX_AGE_MS = 5 * 60 * 1000;

export function isSubscriptionAllowance(row: ModelAllowance): boolean {
  return row.billing === 'subscription' || (row.billing === undefined
    && (row.provider === 'claude' || row.provider === 'codex') && row.reason !== 'unsupported');
}

/** Bar colour for a known percentage: green above 25%, amber down to 11%, red at 10% or less. */
export type AllowanceLevel = 'ok' | 'low' | 'critical';
export function allowanceLevel(percent: number): AllowanceLevel {
  return percent <= 10 ? 'critical' : percent <= 25 ? 'low' : 'ok';
}

export function isAllowanceOutdated(observedAt: string | null, now = Date.now()): boolean {
  const age = observedAt === null ? NaN : now - Date.parse(observedAt);
  return !(age >= 0 && age < ALLOWANCE_MAX_AGE_MS);
}

/** A window keeps its last number until it resets. A reset never implies that 100% is back. */
export function currentAllowanceWindows(windows: readonly AllowanceWindow[], now = Date.now()): AllowanceWindow[] {
  return windows.map(window => {
    const reset = window.resetAt === null ? null : Date.parse(window.resetAt);
    const percent = window.remainingPercent;
    const valid = typeof percent === 'number' && Number.isFinite(percent) && percent >= 0 && percent <= 100;
    return { ...window, remainingPercent: valid && (reset === null || (Number.isFinite(reset) && reset > now)) ? percent : null };
  });
}

type KnownWindow = AllowanceWindow & { remainingPercent: number };
const isKnown = (window: AllowanceWindow): window is KnownWindow => {
  const percent = window.remainingPercent;
  return typeof percent === 'number' && percent >= 0 && percent <= 100;
};

/** Of the limits with a known number the one with the least left: it says what is left of the plan. */
export function tightestLimit({ status, windows }: ModelAllowance): KnownWindow | undefined {
  if (status !== 'available' && status !== 'stale') return undefined;
  return windows.filter(isKnown).sort((left, right) => left.remainingPercent - right.remainingPercent)[0];
}

export const modelAllowancePercent = (allowance: ModelAllowance): number | null => tightestLimit(allowance)?.remainingPercent ?? null;
