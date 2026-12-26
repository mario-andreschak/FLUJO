import { useReading } from '@/frontend/hooks/useReading';
import { FLUJO_SERVER_NAME } from '@/shared/flujoAgent';
import { machineOfFleetModelId } from '@/shared/fleetModels';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useSetupServices } from './services';

/**
 * An AI of another machine reaches a folder of this computer only with an app that runs here. Says whether there is one:
 * `undefined` for an AI of this computer, and while it is not known.
 */
export function useFolderThere(setup: Pick<ChatSetup, 'answerer' | 'folder'> | undefined): 'reached' | 'not-reached' | undefined {
  const isThere = Boolean(setup?.folder) && machineOfFleetModelId(setup?.answerer.id) !== null;
  const { apps } = useSetupServices();
  const connected = useReading(isThere ? 'apps' : null, apps).value;
  if (!isThere || !connected) return undefined;
  return connected.some(({ server, machineId }) => !machineId && server !== FLUJO_SERVER_NAME) ? 'reached' : 'not-reached';
}
