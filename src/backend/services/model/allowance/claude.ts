import type { AllowanceSnapshot, AllowanceWindow, AllowanceFailureReason } from '@/shared/types/model/allowance';

export class ClaudeAllowanceError extends Error {
  constructor(readonly reason: AllowanceFailureReason, cause?: unknown, readonly retryAt?: string) {
    super('CLAUDE_ALLOWANCE_UNAVAILABLE', { cause });
  }
}

/** Only reads an already running SDK query; never starts a model or reads credentials. */
export interface ClaudeAllowanceWindow {
  key: string;
  label: string;
  remainingPercent: number | null;
  resetAt: string | null;
  model: string | null;
}

export interface ClaudeAllowanceObservation {
  source: 'claude-sdk-usage';
  observedAt: string;
  accountKey: string;
  windows: ClaudeAllowanceWindow[];
  available: boolean;
}

export function claudeAllowanceSnapshot(observation: ClaudeAllowanceObservation): AllowanceSnapshot {
  return {
    provider: 'claude', source: observation.source, observedAt: observation.observedAt,
    windows: observation.windows.map(({ key, label, remainingPercent, resetAt, model }) => ({
      id: key, label, remainingPercent, resetAt, ...(model ? { modelFamily: model } : {}),
    })),
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

/** Lengths as the other plans write them, so the page can say them in the person's language. */
const FIVE_HOURS = '300 minutes';
const WEEK = '10080 minutes';

/** Claude's plan windows. The same ids name a window in usage reads and in
 * rate-limit events, so a newer event replaces the matching usage window. */
const CLAUDE_WINDOWS: Record<string, readonly [label: string, model: string | null]> = {
  five_hour: [FIVE_HOURS, null], seven_day: [WEEK, null],
  seven_day_oauth_apps: [`OAuth apps · ${WEEK}`, null],
  seven_day_opus: [`Opus · ${WEEK}`, 'opus'], seven_day_sonnet: [`Sonnet · ${WEEK}`, 'sonnet'],
  seven_day_overage_included: [`Fable · ${WEEK}`, 'fable'],
};

/** Usage at or above 100% leaves nothing, never an unknown balance. */
function remainingFromUsed(used: unknown): number | null {
  return typeof used === 'number' && Number.isFinite(used) && used >= 0 ? Math.max(0, 100 - used) : null;
}

function isoTime(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
}

function window(key: string, label: string, value: unknown, model: string | null, usedField = 'utilization'): ClaudeAllowanceWindow {
  const row = record(value);
  return { key, label, model, remainingPercent: remainingFromUsed(row?.[usedField]), resetAt: isoTime(row?.resets_at) };
}

function displayName(value: unknown): string | null {
  const name = record(value)?.display_name;
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 128) : null;
}

/** The usage endpoint's newer `limits[]` rows: classified by `kind`, never by label. */
function serverLimitWindows(rows: unknown[]): ClaudeAllowanceWindow[] {
  const windows: ClaudeAllowanceWindow[] = [];
  for (const [index, value] of rows.slice(0, 64).entries()) {
    const row = record(value);
    const kind = typeof row?.kind === 'string' ? row.kind.slice(0, 64) : '';
    if (!row || !kind) continue;
    const scope = record(row.scope);
    const model = displayName(scope?.model);
    const surface = displayName(scope?.surface);
    if (kind === 'session') windows.push(window('five_hour', FIVE_HOURS, row, null, 'percent'));
    else if (kind === 'weekly_all') windows.push(window('seven_day', WEEK, row, null, 'percent'));
    else {
      const weekly = row.group === 'weekly' || kind.startsWith('weekly');
      const name = model ?? surface ?? kind;
      windows.push(window(`limit:${index}`, weekly ? `${name} · ${WEEK}` : name, row, model, 'percent'));
    }
  }
  return windows;
}

export function normalizeClaudeAllowance(value: unknown, accountKey: string, observedAt = new Date().toISOString()): ClaudeAllowanceObservation {
  const data = record(value);
  const limits = record(data?.rate_limits);
  const windows: ClaudeAllowanceWindow[] = [];
  if (data?.rate_limits_available === true && limits) {
    for (const [key, [label, model]] of Object.entries(CLAUDE_WINDOWS)) {
      if (record(limits[key])) windows.push(window(key, label, limits[key], model));
    }
    if (Array.isArray(limits.model_scoped)) {
      for (const [index, value] of limits.model_scoped.slice(0, 64).entries()) {
        const name = displayName(value);
        if (name) windows.push(window(`model:${index}`, name, value, name));
      }
    }
    // Older fields stay authoritative while the endpoint still sends them.
    if (!windows.length && Array.isArray(limits.limits)) windows.push(...serverLimitWindows(limits.limits));
  }
  return { source: 'claude-sdk-usage', observedAt, accountKey, windows, available: windows.length > 0 };
}

/** Body of `GET /api/oauth/usage`; null when it names no plan window. */
export function claudeOAuthUsageSnapshot(body: unknown, accountKey: string, observedAt = new Date().toISOString()): AllowanceSnapshot | null {
  const observation = normalizeClaudeAllowance({ rate_limits_available: true, rate_limits: body }, accountKey, observedAt);
  return observation.available ? { ...claudeAllowanceSnapshot(observation), source: 'claude-oauth-usage' } : null;
}

/**
 * What one answer from the usage page means. Throttling keeps the provider's
 * Retry-After (seconds or an HTTP date, within a day). 401 usually means an
 * access token that is being refreshed: an ordinary, retryable failure. Only
 * 403 says this credential cannot read usage. Nothing here invents a balance.
 */
export function claudeOAuthUsageResult(response: { status: number; retryAfter: string | null; body: string },
  accountKey: string, now = Date.now()): AllowanceSnapshot {
  if (response.status === 429) {
    const header = response.retryAfter;
    const seconds = header && /^\d+$/.test(header) ? Number(header) : NaN;
    const date = header && /^[A-Za-z]{3}, /.test(header) ? Date.parse(header) : NaN;
    const deadline = Number.isFinite(seconds) ? now + seconds * 1000 : Number.isFinite(date) ? date : now + 60_000;
    throw new ClaudeAllowanceError('rate-limited', undefined, new Date(Math.min(Math.max(deadline, now + 1000), now + 24 * 60 * 60 * 1000)).toISOString());
  }
  if (response.status < 200 || response.status > 299) {
    throw new ClaudeAllowanceError(response.status === 403 ? 'usage-permission' : 'collection-failed');
  }
  let value: unknown;
  try { value = JSON.parse(response.body); }
  catch (cause) { throw new ClaudeAllowanceError('collection-failed', cause); }
  const snapshot = claudeOAuthUsageSnapshot(value, accountKey, new Date(now).toISOString());
  if (!snapshot) throw new ClaudeAllowanceError('collection-failed');
  return snapshot;
}

function epochTime(value: unknown): string | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value * 1000 <= 8.64e15
    ? new Date(value * 1000).toISOString() : null;
}

/** One plan window from a rate-limit report; `utilization` is a 0-1 fraction there. */
function reportedWindow(type: string, status: unknown, utilization: unknown, resetsAt: unknown): AllowanceWindow | undefined {
  const known = Object.hasOwn(CLAUDE_WINDOWS, type) ? CLAUDE_WINDOWS[type] : undefined;
  if (!known) return undefined;
  const used = status === 'rejected' ? 100
    : typeof utilization === 'number' && Number.isFinite(utilization) && utilization >= 0 ? Math.round(utilization * 1000) / 10 : null;
  if (used === null) return undefined;
  const [label, model] = known;
  return { id: type, label, remainingPercent: remainingFromUsed(used), resetAt: epochTime(resetsAt), ...(model ? { modelFamily: model } : {}) };
}

/**
 * The SDK's `rate_limit_event` repeats Claude's rate-limit response headers.
 * They come with model turns, so they also reach a setup-token that may not
 * read the usage page. Claude Code 2.1.316 and later report every plan window
 * in `unifiedWindows` (a 0-1 `utilization` each), near a limit or not. Older
 * ones send a number only near a limit: `allowed_warning` with `utilization`,
 * or `rejected` for a window that is used up. `allowed` ends earlier warnings.
 * The result is applied in order: 'clear' first drops older signals.
 */
export function claudeRateLimitSignals(info: unknown, observedAt = new Date().toISOString()): Array<AllowanceSnapshot | 'clear'> {
  const data = record(info);
  if (!data) return [];
  const windows = new Map<string, AllowanceWindow>();
  for (const [type, value] of Object.entries(record(data.unifiedWindows) ?? {})) {
    const row = record(value);
    const window = row && reportedWindow(type, row.status, row.utilization, row.resetsAt);
    if (window) windows.set(type, window);
  }
  const type = typeof data.rateLimitType === 'string' ? data.rateLimitType : '';
  if (data.status === 'allowed_warning' || data.status === 'rejected') {
    const named = reportedWindow(type, data.status, data.status === 'rejected' ? undefined : data.utilization, data.resetsAt);
    if (named && (!windows.has(type) || data.status === 'rejected')) windows.set(type, named);
  }
  const snapshot: AllowanceSnapshot | undefined = windows.size
    ? { provider: 'claude', source: 'claude-rate-limit-event', observedAt, windows: [...windows.values()] } : undefined;
  if (data.status === 'allowed') return snapshot ? ['clear', snapshot] : ['clear'];
  return snapshot ? [snapshot] : [];
}

/** Experimental capability is optional; timeout/failure cannot delay or fail execution. */
export async function collectClaudeAllowance(query: unknown, accountKey: string, timeoutMs = 500): Promise<ClaudeAllowanceObservation> {
  const unavailable = () => normalizeClaudeAllowance(null, accountKey);
  const method = (query as { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: unknown } | null)
    ?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (typeof method !== 'function') return unavailable();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(() => method.call(query, { skipBehaviors: true }))
        .then(value => normalizeClaudeAllowance(value, accountKey), unavailable),
      new Promise<ClaudeAllowanceObservation>(resolve => {
        timer = setTimeout(() => resolve(unavailable()), Math.max(1, Math.min(timeoutMs, 2000)));
      }),
    ]);
  } catch {
    return unavailable();
  } finally {
    if (timer) clearTimeout(timer);
  }
}
