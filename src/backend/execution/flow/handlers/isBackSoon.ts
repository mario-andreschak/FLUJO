import { setTimeout as sleep } from 'node:timers/promises';
import { mcpService } from '@/backend/services/mcp';
import { tellWait } from '@/backend/services/mcp/untilAppIsReady';
import { APP_AWAY_WAIT_STATUS } from '@/shared/types/mcp/appWait';
import type { AppAway } from '@/shared/types/mcp/missingApp';
import type { CallingWork } from './liveToolIdentities';

/** A computer that gets another address, or whose network is gone for a moment, is back within this time. */
const SHORT_BREAK_MS = 30_000;
const LOOK_AGAIN_MS = 1_000;

const breakEnds = ({ code, since }: AppAway): number => (code === 'PEER_UNREACHABLE' ? Date.parse(since) + SHORT_BREAK_MS : 0);

/** Each try to reach such a computer takes many seconds. Its apps start again by themselves when it is back (`startAppsOf`). */
export const isAwayForLonger = (away: AppAway): boolean => away.code === 'PEER_UNREACHABLE' && Date.now() >= breakEnds(away);

/** Waits out a short break of the line to the computer an app is on. True once that computer answers again. */
export async function isBackSoon(app: string, { conversationId, signal }: CallingWork = {}): Promise<boolean> {
  const { away } = await mcpService.getServerStatus(app);
  if (!away) return false;
  const { machineId, machine = '' } = away;
  const until = breakEnds(away);
  if (Date.now() >= until) return false;
  const [{ getLink }, { machineAnswers }] = await Promise.all([import('@/backend/services/fleet/links'), import('@/backend/services/fleet/client')]);
  const link = await getLink(machineId);
  if (!link) return false;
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
