import { useEffect, useMemo, useState } from 'react';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import type { Persona } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { ChatSetup } from '@/shared/types/chatPage';

export type Answerer = ChatSetup['answerer'] & { note?: string };

const canAnswer = ({ provisioningState, lifecycleState }: Persona) =>
  provisioningState !== 'pending' && lifecycleState !== 'disabled' && lifecycleState !== 'error';

const favoritesFirst = (left: Flow, right: Flow) =>
  Number(right.favorite ?? false) - Number(left.favorite ?? false) || left.name.localeCompare(right.name);

/** Everybody who can answer in a chat, read again every time somebody wants to choose. */
export function useAnswerers() {
  const models = useChatModels('');
  const [agents, setAgents] = useState<Flow[]>();
  const [people, setPeople] = useState<Persona[]>();
  useEffect(() => {
    let isOver = false;
    flowService.loadFlows({ refresh: true })
      .then(flows => { if (!isOver) setAgents([...flows].sort(favoritesFirst)); }, () => { if (!isOver) setAgents([]); });
    personasService.list()
      .then(personas => { if (!isOver) setPeople(personas.filter(canAnswer)); }, () => { if (!isOver) setPeople([]); });
    return () => { isOver = true; };
  }, []);

  return useMemo(() => ({
    isLoading: models.loading || !agents || !people,
    failed: models.failed,
    retry: models.retry,
    ais: models.selectable.map((model): Answerer => ({ kind: 'ai', id: model.id, name: model.displayName || model.name })),
    agents: (agents ?? []).map(({ id, name, description }): Answerer => ({ kind: 'agent', id, name, note: description })),
    withMemory: (people ?? []).map(({ id, name }): Answerer => ({ kind: 'memory', id, name })),
  }), [models, agents, people]);
}
