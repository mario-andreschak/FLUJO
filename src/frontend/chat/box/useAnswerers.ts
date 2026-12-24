import { useEffect, useState } from 'react';
import { useChatModels } from '@/frontend/components/Chat/hooks/useChatModels';
import { flowService } from '@/frontend/services/flow';
import { personasService } from '@/frontend/services/personas';
import type { Persona } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { ChatSetup } from '@/shared/types/chatPage';
import { answersNewChats, newChatAiOf } from '@/shared/types/model/newChats';

export type Answerer = ChatSetup['answerer'] & { note?: string };

const canAnswer = ({ provisioningState, lifecycleState }: Persona) =>
  provisioningState !== 'pending' && lifecycleState !== 'disabled' && lifecycleState !== 'error';

const favoritesFirst = (left: Flow, right: Flow) =>
  Number(right.favorite ?? false) - Number(left.favorite ?? false) || left.name.localeCompare(right.name);

const readAgents = async (): Promise<Answerer[]> => (await flowService.readFlows())
  .toSorted(favoritesFirst)
  .map(({ id, name, description }) => ({ kind: 'agent', id, name, note: description }));

const readAgentsWithMemory = async (): Promise<Answerer[]> => (await personasService.list())
  .filter(canAnswer)
  .map(({ id, name }) => ({ kind: 'memory', id, name }));

/** The AI for new chats the person chose in the FLUJO agent, if any. */
const readNewChatAi = async (): Promise<Answerer[]> => {
  const id = newChatAiOf(await flowService.readFlows());
  return id ? [{ kind: 'ai', id, name: '' }] : [];
};

const aiOf = ({ id, displayName, name }: Model): Answerer => ({ kind: 'ai', id, name: displayName || name });

/** Read again with every new `request`; undefined reads nothing. What was read last stays until there is an answer. */
function useList(request: number | undefined, read: () => Promise<Answerer[]>) {
  const [known, setKnown] = useState<{ answerers?: Answerer[]; failed: boolean }>({ failed: false });
  useEffect(() => {
    if (request === undefined) return undefined;
    let isOver = false;
    read().then(
      answerers => { if (!isOver) setKnown({ answerers, failed: false }); },
      () => { if (!isOver) setKnown(({ answerers }) => ({ answerers, failed: true })); },
    );
    return () => { isOver = true; };
  }, [request, read]);
  return known;
}

/** Everybody who can answer in a chat, read again every time somebody wants to choose. */
export function useAnswerers() {
  const models = useChatModels('');
  const [attempt, setAttempt] = useState(0);
  const agents = useList(attempt, readAgents);
  const withMemory = useList(attempt, readAgentsWithMemory);
  return {
    isLoading: models.loading || [agents, withMemory].some(({ answerers, failed }) => !answerers && !failed),
    aisFailed: models.failed,
    agentsFailed: agents.failed || withMemory.failed,
    retry() {
      models.retry();
      setAttempt(attempt + 1);
    },
    ais: models.selectable.map(aiOf),
    agents: agents.answerers ?? [],
    withMemory: withMemory.answerers ?? [],
  };
}

/**
 * Who answers in a new chat: the first of `wished` who is still there, else the AI for new chats. As long as nobody knows
 * whether somebody is there, they are.
 */
export function useFirstAnswerer(isWanted: boolean, wished: ReadonlyArray<ChatSetup['answerer'] | undefined>) {
  const asksFor = (kind: Answerer['kind']) => isWanted && wished.some(answerer => answerer?.kind === kind) ? 0 : undefined;
  const { all, loading, failed } = useChatModels(isWanted ? '' : null);
  const known: Partial<Record<Answerer['kind'], ReadonlyArray<{ id: string }>>> = {
    ai: loading || failed ? undefined : all,
    agent: useList(asksFor('agent'), readAgents).answerers,
    memory: useList(asksFor('memory'), readAgentsWithMemory).answerers,
  };
  const ofAgent = useList(isWanted ? 0 : undefined, readNewChatAi);
  const first = ofAgent.answerers || ofAgent.failed ? answersNewChats(all, ofAgent.answerers?.[0]?.id) : undefined;
  const isThere = ({ kind, id }: ChatSetup['answerer']) => known[kind]?.some(one => one.id === id) ?? true;
  return wished.find(answerer => answerer && isThere(answerer)) ?? (first && aiOf(first));
}
