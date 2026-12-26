'use client';

import { useState } from 'react';
import { Alert } from '@mui/material';
import RemoteAndA2APicker from '@/frontend/components/Chat/RemoteAndA2APicker';
import type { RemotePick } from '@/frontend/components/Chat/remotePick';
import { FLEET_API, fleetRequest } from '@/frontend/components/Fleet/api';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { a2aService } from '@/frontend/services/a2a';
import { MODEL_CATALOG_CHANGED_EVENT } from '@/frontend/services/model';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { FleetProblem, FleetUseResult } from '@/shared/types/fleet';
import type { Answerer } from './answerers';
import { useDoing } from './useDoing';
import styles from './Setup.module.css';
import { Reason } from '@/frontend/components/ui';

/** What linked machines and outside agents share. The one that is chosen becomes an AI of this installation. */
export function FromMachine({ onConnected }: { onConnected: (answerer: Answerer) => void }) {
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
  const take = ({ key, name, input }: RemotePick) => {
    setTaken(key);
    setProblem(undefined);
    void taking.run(() => idHere(input), id => {
      if (!id) return;
      window.dispatchEvent(new Event(MODEL_CATALOG_CHANGED_EVENT));
      onConnected({ kind: 'ai', id, name });
    });
  };

  return (
    <div className={styles.chooser}>
      {problem && <FleetProblemAlert problem={problem} dense />}
      {taking.failed !== undefined && <Alert severity="error"><Reason says={t('chat.remote.failed')}>{taking.failed}</Reason></Alert>}
      <RemoteAndA2APicker purpose="lead" pendingKey={taking.isBusy ? taken : null} onPickFleet={take} onPickA2A={take} />
    </div>
  );
}
