import type { LinkedMachine } from '@/shared/types/fleet';
import { linkName, listLinks } from './links';
import { isAway } from './reachReports';

export const linkedMachines = async (): Promise<LinkedMachine[]> => (await listLinks()).map((link) => ({
  machineId: link.machineId,
  name: linkName(link),
  ...(isAway(link) ? { awaySince: link.lastSeenAt ?? link.unreachableSince ?? link.pairedAt } : {}),
}));
