import type { ExecutionStreamSession } from '@/backend/execution/flow/engine/executionStream';
import { whereItMoves } from '@/backend/services/theStart';
import type { ChangeTopic, ChangeWord } from '@/shared/types/changes';
import { followWorkspaceChanges, unchangedFor } from '@/utils/workspaceChanges';

/** Changes this close together reach a window as one word. FLUJO that ends does not wait for that. */
const GATHER_MS = 250;

/** Tells a window on its stream which parts of its workspace changed. */
export function followChanges(session: ExecutionStreamSession): void {
  const say = (word: ChangeWord) => session.sendNamed(word.type, word.data);
  const gathered = new Set<ChangeTopic>();
  let gathering: ReturnType<typeof setTimeout> | undefined;
  const tell = () => {
    clearTimeout(gathering);
    gathering = undefined;
    const topics = [...gathered];
    gathered.clear();
    say({ type: 'changed', data: { topics, ...(topics.includes('address') && { moves: whereItMoves() }) } });
  };
  session.onCleanup(followWorkspaceChanges((topic) => {
    gathered.add(topic);
    if (topic === 'closed' || topic === 'address') tell();
    else gathering ??= setTimeout(tell, GATHER_MS);
  }));
  session.onCleanup(() => clearTimeout(gathering));
  say({ type: 'unchanged', data: unchangedFor() });
}
