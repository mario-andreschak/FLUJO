import { Cron } from 'croner';
import {
  AutomationReason,
  PlannedExecutionState,
  RunRecordStatus,
  UrlWatchTriggerConfig,
} from '@/shared/types/plannedExecution';
import { createLogger } from '@/utils/logger';
import { ArmedTrigger } from './types';
import { commitPendingAfterOutcome, hashResult, MAX_PENDING_DELIVERY_FAILURES } from './pollEvaluators';

const log = createLogger('backend/services/scheduler/triggers/urlWatch');

/** Abort a hung fetch after this long. */
const FETCH_TIMEOUT_MS = 30_000;
/** Cap the fetched-content excerpt handed to the flow. */
const MAX_CONTEXT_CHARS = 8192;

export interface UrlWatchDeps {
  /** Trusted durable definition admission, repeated before each effect. */
  assertCurrent?: () => Promise<void>;
  loadState: () => Promise<PlannedExecutionState>;
  saveState: (patch: Partial<PlannedExecutionState>) => Promise<void>;
  /**
   * Dispatch the run and RESOLVE with its outcome (issue #75), so the baseline
   * hash is advanced only once the run actually processed the change — a
   * skipped/failed run leaves it un-consumed for the next check to retry.
   */
  onFire: (payload: {
    summary: string;
    context: unknown;
    /** Stable content identity; unchanged until the baseline commits. */
    deliveryId: string;
  }) => Promise<{ status: RunRecordStatus; conditionRejected?: boolean }>;
  onError: (message: string, reason?: AutomationReason) => void;
  /** Called after every successful check (fired or not) — clears stale errors. */
  onSuccess?: () => void;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Watch an online resource: fetch the URL on a cron schedule, hash the body,
 * fire when the hash differs from the last check. The first successful fetch
 * primes the baseline without firing; an immediate check runs at arm time, so
 * after a FLUJO restart a change that happened while closed fires naturally.
 * Non-2xx responses and network errors surface as trigger errors (no run).
 *
 * NOTE: pages that embed ever-changing content (timestamps, session tokens)
 * hash differently on every fetch — the UI warns about this; prefer stable
 * endpoints (APIs, feeds, raw files).
 */
export function armUrlWatch(config: UrlWatchTriggerConfig, deps: UrlWatchDeps): ArmedTrigger {
  const doFetch = deps.fetchImpl ?? fetch;
  let busy = false;
  let disposed = false;
  const onError: typeof deps.onError = (...problem) => { if (!disposed) deps.onError(...problem); };

  const check = async (): Promise<void> => {
    if (disposed || busy) {
      return;
    }
    busy = true;
    try {
      await deps.assertCurrent?.();
      const response = await doFetch(config.url, {
        redirect: 'follow',
        headers: { 'User-Agent': 'FLUJO-url-watch' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        onError(`The URL answered with HTTP ${response.status}`, { kind: 'website-status', status: response.status });
        return;
      }
      await deps.assertCurrent?.();
      const body = await response.text();
      await deps.assertCurrent?.();
      const hash = hashResult(body);

      const state = await deps.loadState();
      await deps.assertCurrent?.();
      if (disposed) {
        return;
      }
      if (!state.lastHash) {
        await deps.saveState({ lastHash: hash });
        deps.onSuccess?.();
        return; // first fetch primes the baseline without firing
      }
      if (state.lastHash === hash) {
        deps.onSuccess?.();
        return;
      }
      // Content changed → fire, but advance the baseline only once the run
      // actually processes the change (commit-after-success, issue #75).
      await deps.assertCurrent?.();
      const { status, conditionRejected } = await deps.onFire({
        summary: 'Online content changed',
        // Retain identity across ambiguous admission/crash retries, but advance
        // generation after a known terminal failure so bounded retries can run
        // as new mailbox work instead of deduplicating the same error forever.
        deliveryId: `url-watch-${hash}-attempt-${state.pendingFailures ?? 0}`,
        context: {
          url: config.url,
          status: response.status,
          contentType: response.headers.get('content-type') ?? undefined,
          content:
            body.length > MAX_CONTEXT_CHARS
              ? `${body.slice(0, MAX_CONTEXT_CHARS)}… (truncated, ${body.length} chars total)`
              : body,
        },
      });
      if (disposed) {
        return; // disarmed while the run was in flight
      }
      await deps.assertCurrent?.();
      const { giveUpError } = await commitPendingAfterOutcome({
        status,
        conditionRejected,
        pendingState: { lastHash: hash },
        priorFailures: state.pendingFailures ?? 0,
        saveState: deps.saveState,
      });
      if (giveUpError) {
        onError(giveUpError, { kind: 'gave-up', tries: MAX_PENDING_DELIVERY_FAILURES });
      }
    } catch (error) {
      const isSilent = error instanceof Error && error.name === 'TimeoutError';
      const message =
        isSilent
          ? `The URL did not answer within ${FETCH_TIMEOUT_MS / 1000}s`
          : error instanceof Error
            ? error.message
            : String(error);
      log.warn(`URL check failed for ${config.url}: ${message}`);
      onError(message, isSilent ? { kind: 'website-silent' } : undefined);
    } finally {
      busy = false;
    }
  };

  const job = new Cron(
    config.cron,
    { timezone: config.timezone, unref: true },
    () => void check()
  );
  // Baseline (or natural catch-up) right away, not only at the next cron tick.
  void check();

  return {
    dispose: () => {
      disposed = true;
      job.stop();
    },
    nextRun: () => job.nextRun()?.toISOString() ?? null,
  };
}
