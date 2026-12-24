import JSZip from 'jszip';
import { makeLocalRequest } from '../utils/localRequest';
import { addAndSave, messageFiles, newChat, restartFlujo, savedFile, says, keepLogsNextToChats } from '../helpers/chatOnDisk';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));
jest.mock('@/frontend/components/Chat', () => ({}));

import { GET as LIST } from '@/app/v1/chat/conversations/route';
import { GET as CHAINS } from '@/app/v1/chat/conversation-chains/route';
import { POST as BACKUP } from '@/app/api/backup/route';
import { listConversationSummaries, refreshConversationInIndex, removeConversationFromIndex } from '@/backend/execution/flow/conversationIndex';

const id = 'three-files', steps = 450;
const messages = Array.from({ length: steps }, (_, index) => says(`m-${index}`, index === 3 ? 'where the pelican sleeps' : `text ${index}`, index % 2 ? 'assistant' : 'user'));
messages[7] = { ...messages[7], fleetRun: { machineId: 'workshop', machineName: 'Workshop' } };

beforeAll(async () => {
  keepLogsNextToChats();
  const state = newChat(id);
  Object.assign(state, { source: 'schedule', statisticsPlannedExecutionName: 'Nightly report', lastResponse: undefined });
  await addAndSave(state, messages);
  await restartFlujo(id);
});

describe('what reads the chats of others finds the messages of a chat that lies in several files', () => {
  it('is set up with such a chat', async () => {
    expect(await messageFiles(id)).toHaveLength(3);
    expect((await savedFile(id)).messages).toEqual([]);
  });

  it('finds a text in its first file', async () => {
    const search = async (term: string) => {
      const response = await LIST(makeLocalRequest({ url: `http://localhost:4200/v1/chat/conversations?dimension=content&search=${term}` }));
      return (await response.json() as Array<{ id: string }>).map(chat => chat.id);
    };
    expect(await search('pelican')).toEqual([id]);
    expect(await search('flamingo')).toEqual([]);
  });

  it('titles a finished automation by its last answer', async () => {
    const response = await LIST(makeLocalRequest({ url: 'http://localhost:4200/v1/chat/conversations' }));
    expect(await response.json()).toEqual([expect.objectContaining({ id, title: `text ${steps - 1}` })]);
  });

  it('is in the chat list with the title and the machine that its messages tell', async () => {
    removeConversationFromIndex(id);
    await refreshConversationInIndex(id);
    expect(await listConversationSummaries()).toEqual([expect.objectContaining({ id, title: `text ${steps - 1}`, machine: 'Workshop' })]);
  });

  it('shows its last message and its length in the chain', async () => {
    const response = await CHAINS(makeLocalRequest({ url: `http://localhost:4200/v1/chat/conversation-chains?root=${id}` }));
    const [chat] = (await response.json() as { chains: Array<{ nodes: Array<Record<string, unknown>> }> }).chains[0].nodes;
    expect(chat).toMatchObject({ id, messageCount: steps, lastMessage: { text: `text ${steps - 1}` } });
  });

  it('puts all of its messages into a backup', async () => {
    const response = await BACKUP(makeLocalRequest({ body: { selections: ['chatHistory'], password: '' } }));
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const name = Object.keys(zip.files).find(file => file.endsWith(`${id}.json`))!;
    const chat = JSON.parse(await zip.file(name)!.async('string'));
    expect(chat.messages).toEqual(messages);
    expect(chat).not.toHaveProperty('messageSegments');
  });
});
