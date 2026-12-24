import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { conversationLogFile, conversationMessageFiles } from '@/backend/execution/flow/conversationFiles';
import { makeLocalRequest } from '../utils/localRequest';
import { addAndSave, messageFiles, newChat, restartFlujo, savedFile, says, keepLogsNextToChats } from '../helpers/chatOnDisk';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));
jest.mock('@/frontend/components/Chat', () => ({}));

import { GET as LIST } from '@/app/v1/chat/conversations/route';
import { GET as CHAINS } from '@/app/v1/chat/conversation-chains/route';
import { POST as BACKUP } from '@/app/api/backup/route';
import { closeConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { listConversationSummaries, refreshConversationInIndex, removeConversationFromIndex } from '@/backend/execution/flow/conversationIndex';

const id = 'three-files', steps = 450;
const messages = Array.from({ length: steps }, (_, index) => says(`m-${index}`, index === 3 ? 'where the pelican sleeps' : `text ${index}`, index % 2 ? 'assistant' : 'user'));
messages[7] = { ...messages[7], fleetRun: { machineId: 'workshop', machineName: 'Workshop' } };

afterEach(closeConversationSearch);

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

  const chainCard = async (root: string) => {
    const response = await CHAINS(makeLocalRequest({ url: `http://localhost:4200/v1/chat/conversation-chains?root=${root}` }));
    return (await response.json() as { chains: Array<{ nodes: Array<Record<string, unknown>> }> }).chains[0].nodes[0];
  };

  it('shows its last message and its length in the chain', async () => {
    expect(await chainCard(id)).toMatchObject({ id, messageCount: steps, lastMessage: { text: `text ${steps - 1}` } });
  });

  it('shows the last message of a chat that is too large to count', async () => {
    await addAndSave(newChat('huge'), [...Array.from({ length: 12 }, (_, index) => says(`big-${index}`, 'x'.repeat(1_000_000))), says('newest')]);
    await restartFlujo('huge');
    const card = await chainCard('huge');
    expect(card).toMatchObject({ id: 'huge', lastMessage: { text: 'text of newest' } });
    expect(card).not.toHaveProperty('messageCount');
    expect(card).not.toHaveProperty('previewUnavailable');
  });

  const backUp = async () => {
    const response = await BACKUP(makeLocalRequest({ body: { selections: ['chatHistory'], password: '' } }));
    const zip = await JSZip.loadAsync(await response.arrayBuffer());
    const name = Object.keys(zip.files).find(file => file.endsWith(`${id}.json`))!;
    return { status: response.headers.get('X-Flujo-Backup-Status'), chat: JSON.parse(await zip.file(name)!.async('string')) };
  };

  it('puts all of its messages into a backup', async () => {
    const { status, chat } = await backUp();
    expect(status).toBe('complete');
    expect(chat.messages).toEqual(messages);
    expect(chat).not.toHaveProperty('messageSegments');
  });

  it('puts the messages of a lost file into a backup from the log, and says so when they are not there either', async () => {
    const { messageSegments } = await savedFile(id);
    await fs.unlink(path.join(conversationMessageFiles(id), messageSegments![1].file));
    const healed = await backUp();
    expect(healed.status).toBe('complete');
    expect(healed.chat.messages).toEqual(messages);

    await fs.unlink(conversationLogFile(id));
    const rest = await backUp();
    expect(rest.status).toBe('partial');
    expect(rest.chat.messages).toEqual([...messages.slice(0, 200), ...messages.slice(400)]);
  });
});
