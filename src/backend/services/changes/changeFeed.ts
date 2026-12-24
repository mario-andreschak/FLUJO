import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { ExecutionStreamSession } from '@/backend/execution/flow/engine/executionStream';
import type { ChangedWord, ChangeHello, ChangeTopic } from '@/shared/types/changes';
import { followWorkspaceChanges, unchangedFor } from '@/utils/workspaceChanges';

/** Changes this close together reach a window as one word. */
const GATHER_MS = 250;
const PING_EVERY_MS = 15_000;

/** The events of a run that change how its chat looks in a list. */
const CHAT_LIST_EVENTS = new Set(['run:start', 'run:paused', 'run:awaiting_approval', 'run:done', 'recovery:transition', 'recovery:retry']);

/** One window's stream of changes. The caller has checked `executionEventBus.ensureGlobalProjection()`. */
export function followChanges(session: ExecutionStreamSession): void {
  const gathered = new Set<ChangeTopic>();
  let gathering: ReturnType<typeof setTimeout> | undefined;
  const gather = (topic: ChangeTopic) => {
    gathered.add(topic);
    gathering ??= setTimeout(() => {
      gathering = undefined;
      const word: ChangedWord = { topics: [...gathered] };
      gathered.clear();
      session.sendNamed('changed', word);
    }, GATHER_MS);
  };
  const stopChanges = followWorkspaceChanges(gather);
  const stopEvents = executionEventBus.subscribeGlobal(({ event }) => {
    if (CHAT_LIST_EVENTS.has(event.type)) gather('chats');
  });
  const ping = setInterval(() => session.sendNamed('ping', {}), PING_EVERY_MS);
  session.onCleanup(() => {
    clearTimeout(gathering);
    clearInterval(ping);
    stopEvents();
    stopChanges();
  });
  const hello: ChangeHello = { pingEvery: PING_EVERY_MS, sameFor: unchangedFor() };
  session.sendNamed('hello', hello);
}
