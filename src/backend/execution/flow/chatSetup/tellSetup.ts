import { createHash } from 'node:crypto';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { ChangeTopic } from '@/shared/types/changes';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { followWorkspaceChanges } from '@/utils/workspaceChanges';
import { warmConversationSequence } from '../conversationLog';
import { executionEventBus } from '../engine/ExecutionEventBus';
import { loadConversationMetadataReadOnly } from '../loadConversationState';
import { setupOfChat, type SavedChat } from './setupOfChat';

const log = createLogger('backend/execution/flow/chatSetup/tellSetup');

/** What a setup says also changes here: who answers is deleted, gets another name or comes back. */
const SETUP_TOPICS = new Set<ChangeTopic>(['agents', 'fleet', 'models', 'projects', 'servers']);
const concernsSetups = (topic: ChangeTopic, collection?: string) =>
  topic === 'personas' ? collection === ENDURING_AGENT_COLLECTIONS.personas : SETUP_TOPICS.has(topic);

const printOf = (setup: ChatSetup): string => createHash('sha256').update(JSON.stringify(setup)).digest('base64');

interface Watched { followers: number; stop(): void; look: Promise<void>; again: boolean }

// Next bundles this module more than once; all copies share one memory.
const shared = globalThis as typeof globalThis & { __flujoSetupNews?: { known: Map<string, string>; watched: Map<string, Watched> } };
const news = () => (shared.__flujoSetupNews ??= { known: new Map(), watched: new Map() });

function tell(conversationId: string, setup: ChatSetup): void {
  news().known.set(workspaceCacheKey(conversationId), printOf(setup));
  executionEventBus.change(conversationId, { type: 'setup', setup });
}

/** Whoever reads the setup of a chat says so here: windows that still have an older one hear of it, also later. */
export function noteSetup(conversationId: string, setup: ChatSetup): void {
  const key = workspaceCacheKey(conversationId);
  const known = news().known.get(key);
  if (known === undefined) news().known.set(key, printOf(setup));
  else if (known !== printOf(setup)) tell(conversationId, setup);
}

async function withSetup(conversationId: string, act: typeof tell, atWork?: SavedChat): Promise<void> {
  try {
    const chat = atWork ?? await loadConversationMetadataReadOnly(conversationId);
    await warmConversationSequence(conversationId);
    if (chat) act(conversationId, await setupOfChat(conversationId, chat));
  } catch (error) {
    log.warn(`The windows that show chat ${conversationId} did not hear how it is set up now.`, error);
  }
}

/** The setup of a chat changed, in what is saved or in the `chat` that is at work. Windows that show the chat hear of it, or see it when they open it again. */
export const tellSetup = (conversationId: string, atWork?: SavedChat): Promise<void> => withSetup(conversationId, tell, atWork);

/** Something changed that is part of the setup of every chat. */
export const tellShownSetups = () => Promise.all(executionEventBus.followedChats().map(id => tellSetup(id)));

/** While a window shows a chat, it hears when something of its setup is deleted, renamed or brought back. */
export function watchSetup(conversationId: string): () => void {
  const { watched } = news();
  const key = workspaceCacheKey(conversationId);
  const watch = watched.get(key) ?? { followers: 0, stop: () => undefined, look: Promise.resolve(), again: false };
  const lookAgain = () => {
    if (watch.again) return;
    watch.again = true;
    watch.look = watch.look.then(() => {
      watch.again = false;
      return withSetup(conversationId, noteSetup);
    });
  };
  if (watch.followers === 0) {
    watched.set(key, watch);
    watch.stop = followWorkspaceChanges((topic, _id, collection) => { if (concernsSetups(topic, collection)) lookAgain(); });
  }
  watch.followers += 1;
  lookAgain();
  return () => {
    watch.followers -= 1;
    if (watch.followers > 0) return;
    watch.stop();
    watched.delete(key);
  };
}
