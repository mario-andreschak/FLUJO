import { serverLife } from '@/backend/execution/flow/conversationIndex';
import type { ExecutionStreamSession } from '@/backend/execution/flow/engine/executionStream';
import { runningBuild } from '@/backend/services/newVersions/installation';
import type { ChatPageWord } from '@/shared/types/chatPage';
import type { ChangeTopic, ChangeWord } from '@/shared/types/changes';
import { followWorkspaceChanges, unchangedFor } from '@/utils/workspaceChanges';

/** Changes this close together reach a window as one word. */
const GATHER_MS = 250;
/** The page says within about five seconds that FLUJO cannot be reached, so the signs of life come closer together than that. */
const PING_EVERY_MS = 2_000;

/** Tells a window on its stream which parts of its workspace changed. */
export function followChanges(session: ExecutionStreamSession): void {
  const say = (word: ChangeWord) => session.sendNamed(word.type, word.data);
  const gathered = new Set<ChangeTopic>();
  let gathering: ReturnType<typeof setTimeout> | undefined;
  session.onCleanup(followWorkspaceChanges((topic) => {
    gathered.add(topic);
    gathering ??= setTimeout(() => {
      gathering = undefined;
      const topics = [...gathered];
      gathered.clear();
      say({ type: 'changed', data: { topics } });
    }, GATHER_MS);
  }));
  session.onCleanup(() => clearTimeout(gathering));
  say({ type: 'unchanged', data: unchangedFor() });
}

/** The whole stream of a window that shows no chat list. */
export function followOnlyChanges(session: ExecutionStreamSession): void {
  const say = (word: ChatPageWord) => session.sendNamed(word.type, word.data);
  say({ type: 'hello', data: { life: serverLife, build: runningBuild(), pingEvery: PING_EVERY_MS, now: Date.now(), from: {} } });
  const pings = setInterval(() => say({ type: 'ping', data: { now: Date.now(), from: {} } }), PING_EVERY_MS);
  session.onCleanup(() => clearInterval(pings));
  followChanges(session);
}
