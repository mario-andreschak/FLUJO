import { isDeepStrictEqual } from 'node:util';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent, RawExecutionEvent } from '@/shared/types/execution/events';
import { loggedBackwards } from './conversationLog';
import { clearFrozenSystemPrompts } from './systemPromptFreeze';
import type { SharedState } from './types';

/** What the steps of an agent saved for later steps, and its list of tasks. */
export type SavedBySteps = Pick<SharedState, 'variables' | 'variableSources' | 'todos'>;

/** Newest first, so of two values for one name the first counts. */
class Found {
  readonly variables: NonNullable<SavedBySteps['variables']> = {};
  readonly variableSources: NonNullable<SavedBySteps['variableSources']> = {};
  todos?: SavedBySteps['todos'];

  has = (name: string): boolean => Object.hasOwn(this.variables, name);

  add(name: string, value: string, sources: SavedBySteps['variableSources']): void {
    if (this.has(name)) return;
    this.variables[name] = value;
    const source = sources?.[name];
    if (source) this.variableSources[name] = source;
  }

  take(events: readonly ExecutionEvent[]): void {
    for (const event of events) {
      if (event.type === 'todo:update') this.todos ??= event.todos;
      if (event.type !== 'recovery:checkpoint') continue;
      const { variables = {}, variableSources } = event.checkpoint.remembers ?? {};
      for (const [name, value] of Object.entries(variables)) this.add(name, value, variableSources);
    }
  }
}

/** What was saved when the talk ended with the last of `kept`. What the log never names stays as it is now. */
export async function savedUpTo(chat: string, now: SavedBySteps, kept: readonly Pick<FlujoChatMessage, 'id'>[]): Promise<SavedBySteps> {
  const names = Object.keys(now.variables ?? {});
  if (names.length === 0 && !now.todos?.length) return {};
  const ids = new Set(kept.map(({ id }) => id));
  const last = kept.at(-1)?.id;
  const found = new Found();
  const logged = new Set<string>();
  let isListLogged = false;
  let sinceMessage: ExecutionEvent[] = [];
  let sinceRun: ExecutionEvent[] = [];
  let isComplete = false;
  for await (const event of loggedBackwards(chat)) {
    if (event.depth) continue;
    if (event.type === 'run:start' || event.type === 'run:done') {
      sinceRun = [...sinceRun, ...sinceMessage];
      sinceMessage = [];
    }
    if (event.type === 'message' && event.message.role !== 'system') {
      if (ids.has(event.message.id)) found.take(event.message.id === last ? sinceMessage : [...sinceRun, ...sinceMessage]);
      sinceMessage = [];
      sinceRun = [];
      isComplete = names.every(found.has) && (!now.todos?.length || found.todos !== undefined);
      if (isComplete) break;
    }
    if (event.type === 'todo:update') isListLogged = true;
    if (event.type === 'recovery:checkpoint') for (const name of Object.keys(event.checkpoint.remembers?.variables ?? {})) logged.add(name);
    if (event.type === 'todo:update' || (event.type === 'recovery:checkpoint' && event.checkpoint.remembers)) sinceMessage.push(event);
  }
  if (!isComplete) found.take([...sinceRun, ...sinceMessage]);
  for (const name of names) if (!logged.has(name)) found.add(name, now.variables![name], now.variableSources);
  const todos = isListLogged ? found.todos : structuredClone(now.todos);
  return {
    ...(Object.keys(found.variables).length > 0 ? { variables: found.variables } : {}),
    ...(Object.keys(found.variableSources).length > 0 ? { variableSources: found.variableSources } : {}),
    ...(todos?.length ? { todos } : {}),
  };
}

const facts = ({ variables = {}, variableSources = {}, todos = [] }: SavedBySteps) => ({ variables, variableSources, todos });

/** The next step goes on with `next`. Answers what was there, when that was something else. */
export function exchangeSaved(state: SharedState, next: SavedBySteps): SavedBySteps | undefined {
  const { variables, variableSources, todos } = state;
  if (isDeepStrictEqual(facts(state), facts(next))) return undefined;
  Object.assign(state, { variables: next.variables, variableSources: next.variableSources, todos: next.todos });
  clearFrozenSystemPrompts(state);
  return { variables, variableSources, todos };
}

/** Stands in the log of a new chat before its first message, so whoever goes back in it finds what it began with. */
export function savedAtTheBeginning({ variables, variableSources, todos }: SavedBySteps, chat: string): RawExecutionEvent[] {
  return [
    ...(variables ? [{
      type: 'recovery:checkpoint',
      checkpoint: { id: `beginning-${chat}`, phase: 'node:after', attempt: 1, safe: true, effectStatus: 'none', createdAt: Date.now(), remembers: { variables, variableSources } },
    } as const] : []),
    ...(todos?.length ? [{ type: 'todo:update', todos } as const] : []),
  ];
}
