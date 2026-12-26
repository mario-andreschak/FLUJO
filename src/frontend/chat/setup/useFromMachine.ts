import { useState } from 'react';
import type { RemotePick } from '@/frontend/components/Chat/remotePick';
import { FLEET_API, fleetRequest } from '@/frontend/components/Fleet/api';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService } from '@/frontend/services/a2a';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { FleetProblem, FleetUseResult } from '@/shared/types/fleet';
import type { Answerer } from './answerers';
import { useDoing } from './useDoing';

/** Makes what a linked machine or an outside agent shares an AI of this installation. */
export function useFromMachine(onConnected: (answerer: Answerer) => void) {
  const { t } = useI18n();
  const [taken, setTaken] = useState<string>();
  const [problem, setProblem] = useState<FleetProblem>();
  const taking = useDoing();

  const idHere = async ({ modelId, fleet, a2a }: RemotePick['input']): Promise<string | undefined> => {
    if (modelId || !(fleet || a2a)) return modelId;
    if (a2a) return (await a2aService.refreshPeer(a2a.peerId)).localModelId;
    const { machineId, target, targetKind } = fleet!;
    const answer = await fleetRequest<FleetUseResult>(withWorkspaceUrl(FLEET_API.machineUse(machineId)), {
      method: 'POST', body: { kind: targetKind, id: target }, timeoutMs: 60_000,
    }, t);
    if (answer.ok) return answer.data.localId;
    setProblem(answer.problem);
    return undefined;
  };
  const take = ({ key, name, input }: Pick<RemotePick, 'key' | 'name' | 'input'>) => {
    setTaken(key);
    setProblem(undefined);
    void taking.run(() => idHere(input), id => {
      if (!id) return;
      window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
      onConnected({ kind: 'ai', id, name });
    });
  };
  return { take, takenKey: taking.isBusy ? taken ?? null : null, problem, failed: taking.failed };
}
