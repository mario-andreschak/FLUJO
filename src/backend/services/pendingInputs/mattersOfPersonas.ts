import { openChats, rowMaker, type Chats } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { asksNow, placeOfMatter } from '@/shared/types/chatPage';
import { followMatters, type MatterViewer } from './matterNews';

/** The Persona that works in a chat, or in the chat it helps. */
function personaOf(chats: Chats, chat: string): string | undefined {
  const seen = new Set<string>();
  for (let id: string | null | undefined = chat; id && !seen.has(id);) {
    seen.add(id);
    const summary = chats.get(id);
    if (summary?.personaId) return summary.personaId;
    id = summary?.parentConversationId;
  }
  return undefined;
}

/** The ids of what the chats of each Persona ask the person now, the longest waiting first. What an agent wants to remember is no question. */
export async function mattersOfPersonas(viewer: Pick<MatterViewer, 'personas'>): Promise<ReadonlyMap<string, string[]>> {
  const [view, chats, marks] = await Promise.all([
    followMatters({ ...viewer, machines: false }), openChats(viewer.personas), loadConversationMarks(),
  ]);
  const rowOf = rowMaker(chats, marks);
  const ofPersonas = new Map<string, string[]>();
  for (const matter of view.all().sort((left, right) => placeOfMatter(left) - placeOfMatter(right))) {
    const persona = matter.kind === 'note' ? undefined : personaOf(chats, matter.helper ?? matter.chat);
    if (persona === undefined || !asksNow(matter, chats.get(matter.chat) ? rowOf(matter.chat) : undefined)) continue;
    ofPersonas.set(persona, [...ofPersonas.get(persona) ?? [], matter.id]);
  }
  return ofPersonas;
}
