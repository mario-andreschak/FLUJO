import { areWorkspaceWritesHeld, workspaceWritesHeldMs } from '@/backend/services/workspace/workspaceMutationGate';
import { createLogger } from '@/utils/logger';
import { waitWhileProgressing } from '@/utils/progressWait';

const log = createLogger('backend/execution/meeting/reservationHeartbeat');

export interface ReservationHeartbeat {
  lost(): boolean;
  stop(): Promise<void>;
}

/**
 * Keeps renewing something a meeting holds for `ttlMs`. A renewal that fails for
 * another reason than the hold being gone (a disk or lock problem) is tried again
 * at the next beat; the hold only ends when it is taken away or has run out.
 * A renewal without an answer is waited for no longer than one `ttlMs`, also by `stop`.
 * Time in which a backup holds back every write does not count.
 */
export function startReservationHeartbeat(options: {
  holds: string;
  intervalMs: number;
  ttlMs: number;
  renew: () => Promise<{ expiresAt: number }>;
  isLost: (error: unknown) => boolean;
  onLost: (error: unknown) => void;
}): ReservationHeartbeat {
  let stopped = false;
  let lost = false;
  let renewedAt = Date.now();
  let heldUntil = renewedAt + options.ttlMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;

  const beat = async () => {
    try {
      const renewal = await waitWhileProgressing(options.renew(), {
        allowedQuietMs: options.ttlMs, excludeFrozenTime: false, heldUp: () => areWorkspaceWritesHeld(),
      });
      if (!renewal.settled) throw new Error(`Renewing ${options.holds} did not answer before it ran out.`);
      renewedAt = Date.now();
      heldUntil = renewal.value.expiresAt;
    } catch (error) {
      if (!options.isLost(error) && Date.now() < heldUntil + workspaceWritesHeldMs(renewedAt)) {
        log.warn(`Could not renew ${options.holds}; trying again`, error);
        return;
      }
      lost = true;
      options.onLost(error);
    }
  };
  const schedule = () => {
    if (stopped || lost) return;
    timer = setTimeout(() => {
      if (stopped) return;
      inFlight = beat().finally(() => {
        inFlight = undefined;
        schedule();
      });
    }, options.intervalMs);
    timer.unref?.();
  };
  schedule();

  return {
    lost: () => lost,
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (inFlight) await inFlight;
    },
  };
}
