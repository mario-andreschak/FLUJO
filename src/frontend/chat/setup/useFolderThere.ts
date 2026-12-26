import { useReading } from '@/frontend/hooks/useReading';
import { FLUJO_SERVER_NAME } from '@/shared/flujoAgent';
import { machineOfFleetModelId } from '@/shared/fleetModels';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useSetupServices } from './services';

/**
 * An AI of another machine brings the apps of its machine and gets those of this computer that were chosen for the chat.
 * Only with one of them it reaches a folder here. `undefined` for an AI of this computer, and while it is not known.
 */
export function useFolderThere(setup: Pick<ChatSetup, 'answerer' | 'folder' | 'apps'> | undefined): 'reached' | 'not-reached' | undefined {
  const isThere = Boolean(setup?.folder) && machineOfFleetModelId(setup?.answerer.id) !== null;
  const { apps } = useSetupServices();
  const chosen = setup?.apps.filter(({ server, tools }) => server !== FLUJO_SERVER_NAME && tools?.length !== 0) ?? [];
  const connected = useReading(isThere && chosen.length ? 'apps' : null, apps).value;
  if (!isThere) return undefined;
  if (!chosen.length) return 'not-reached';
  if (!connected) return undefined;
  return chosen.some(({ server }) => connected.some(app => app.server === server && !app.machineId)) ? 'reached' : 'not-reached';
}
