import { setTimeout as sleep } from 'node:timers/promises';
import { mcpService } from '@/backend/services/mcp';
import { tellWait } from '@/backend/services/mcp/untilAppIsReady';
import { APP_AWAY_WAIT_STATUS } from '@/shared/types/mcp/appWait';
import type { CallingWork } from './liveToolIdentities';

/** A computer that gets another address, or whose network is gone for a moment, is back within this time. */
const SHORT_BREAK_MS = 30_000;
const LOOK_AGAIN_MS = 1_000;

/** Waits out a short break of the line to the computer an app is on. True once that computer answers again. */
export async function isBackSoon(app: string, { conversationId, signal }: CallingWork = {}): Promise<boolean> {
  const { away } = await mcpService.getServerStatus(app);
  if (!away) return false;
  const { machineId, machine = '', code, since } = away;
  if (code !== 'PEER_UNREACHABLE') return false;
  const [{ getLink }, { fleetReachability, machineAnswers }] = await Promise.all([
    import('@/backend/services/fleet/links'),
    import('@/backend/services/fleet/client'),
  ]);
  const link = await getLink(machineId);
  if (!link) return false;
  const started = Date.parse(since);
  const lastSeen = fleetReachability?.(link)?.lastSeenAt;
  if (lastSeen !== undefined && Number.isFinite(started) && Date.parse(lastSeen) > started) return true;
  const until = (Number.isFinite(started) ? Math.min(started, Date.now()) : 0) + SHORT_BREAK_MS;
  if (Date.now() >= until) return false;
  const over = conversationId ? tellWait(conversationId, machine, APP_AWAY_WAIT_STATUS) : undefined;
  try {
    while (Date.now() < until && !signal?.aborted) {
      if (await machineAnswers(link)) return true;
      await sleep(LOOK_AGAIN_MS, undefined, { signal }).catch(() => undefined);
    }
    return false;
  } finally {
    over?.();
  }
}
