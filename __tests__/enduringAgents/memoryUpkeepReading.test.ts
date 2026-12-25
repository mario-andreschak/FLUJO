/** Memory upkeep reads a chat of any length from its beginning, in parts, and gets past what no AI can read. */
import { readUpkeepPart, upkeepOfConversation } from '@/backend/services/enduringAgents/memoryUpkeepReading';
import { buildMaintainMemoryRoleBehaviorSlot } from '@/backend/services/enduringAgents/roleBehaviorDefaults';
import type { PersonaFlowDispatchRecord } from '@/backend/services/enduringAgents/personaDispatcher';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { addAndSave, keepLogsNextToChats, newChat, restartFlujo } from '../helpers/chatOnDisk';

let workspaces = 0;
const fresh = (task: () => Promise<void>) => runWithWorkspace(`upkeep-reading-${process.pid}-${workspaces += 1}`, () => {
  keepLogsNextToChats();
  return task();
});
const chat = 'chat';

const said = (count: number, content = (index: number) => `Fact ${index}.`) => Array.from({ length: count }, (_, index) => ({
  id: `m${index}`, role: index % 2 ? 'assistant' as const : 'user' as const, content: content(index), timestamp: index + 1,
}));
const saveAsOlderFlujo = (messages: ReturnType<typeof said>) => saveCollectionItem('conversations', chat, { conversationId: chat, messages });

const work = {
  id: 'work', state: 'completed', activityId: 'activity_work', completedAt: 1, admission: { kind: 'assignment', source: {} }, outcome: { conversationId: chat },
} as unknown as PersonaFlowDispatchRecord;

/** Lets upkeep go on until the chat is read or `most` runs are over. Resolves with what the AI has read, in its order. */
async function upkeep(canRead: (text: string, now: number) => boolean, most = 400) {
  const records = [work];
  const read = new Map<string, string>();
  const passedOver: number[] = [];
  let now = 1;
  for (let run = 1; run <= most; run += 1) {
    const { progress, tryAgainAt } = upkeepOfConversation(chat, records);
    const part = (await readUpkeepPart(chat, progress))!;
    if (!part.messages.length) return { runs: run - 1, read, passedOver, finished: true };
    if (!part.reading.passedOver) now = Math.max(now, tryAgainAt);
    const works = canRead(part.messages.map(({ content }) => content).join('\n'), now);
    if (works) {
      for (const { message, content, alreadyRead } of part.messages) if (!alreadyRead) read.set(message.id, (read.get(message.id) ?? '') + content);
      if (part.reading.passedOver) passedOver.push(part.reading.passedOver);
    }
    records.push({
      id: `run${run}`, state: works ? 'completed' : 'error', completedAt: now,
      admission: { kind: 'maintenance', source: { sourceId: 'activity_work' } }, maintenancePlan: { read: part.reading },
    } as unknown as PersonaFlowDispatchRecord);
  }
  return { runs: most, read, passedOver, finished: false };
}

describe('what one upkeep run reads', () => {
  it.each([
    ['a chat an older FLUJO saved', saveAsOlderFlujo],
    ['a chat in message files', async (messages: ReturnType<typeof said>) => {
      await addAndSave(newChat(chat), messages);
      await restartFlujo(chat);
      expect(await loadCollectionItem('conversations', chat, null)).toHaveProperty('messageSegments');
    }],
  ])('begins where the last one ended, or at the beginning: %s', async (_name, save) => fresh(async () => {
    const messages = said(500);
    await save(messages);
    const idsFrom = async (from?: Parameters<typeof readUpkeepPart>[1]) => {
      const part = (await readUpkeepPart(chat, from))!;
      expect(part.reading).toMatchObject({ done: 500, of: 500, through: { messageId: 'm499' } });
      return part.messages.filter(({ alreadyRead }) => !alreadyRead).map(({ message }) => message.id);
    };
    const all = messages.map(({ id }) => id);

    expect(await idsFrom()).toEqual(all);
    expect(await idsFrom({ from: { timestamp: 100 } })).toEqual(all.slice(100));
    expect(await idsFrom({ from: { messageId: 'edited away', timestamp: 100 } })).toEqual(all.slice(100));
    expect(await idsFrom({ from: { messageId: 'm99', timestamp: 100 } })).toEqual(all.slice(100));
  }));

  it('says there is nothing new, and that there is no such chat', async () => fresh(async () => {
    await saveAsOlderFlujo(said(3));
    expect(await readUpkeepPart(chat, { from: { messageId: 'm2', timestamp: 3 } })).toMatchObject({ messages: [], reading: { done: 3, of: 3 } });
    expect(await readUpkeepPart('gone')).toBeUndefined();
  }));

  it('gives an agent only its own answers and what it was asked, also in the next runs', async () => fresh(async () => {
    const ask = (id: string, timestamp: number) => ({ id, role: 'user' as const, content: id, timestamp });
    const answer = (id: string, by: string, timestamp: number) => ({
      id, role: 'assistant' as const, content: id, timestamp, answeredBy: { kind: 'memory', id: by, name: '', ais: [], apps: [], level: 'ask' },
    }) as unknown as FlujoChatMessage;
    const shared = Object.assign(newChat(chat), { memoryAgents: ['ada', 'ben'] });
    const say = async (...messages: FlujoChatMessage[]) => {
      await addAndSave(shared, messages);
      await restartFlujo(chat);
    };
    await say(
      ask('asked Ada', 1), answer('Ada says', 'memory-1', 2), ask('asked Ben', 3), answer('Ben says', 'memory-2', 4),
      ask('asked Ada again', 5), answer('Ada says more', 'memory-1', 6), ask('asked Ben again', 7),
    );
    const heard = async (personaId: string, from?: Parameters<typeof readUpkeepPart>[1]) => {
      const { messages: given, reading } = (await readUpkeepPart(chat, from, personaId))!;
      return { texts: given.map(({ content }) => content), reading };
    };
    expect((await heard('ada')).texts).toEqual(['asked Ada', 'Ada says', 'asked Ada again', 'Ada says more']);
    const ben = await heard('ben');
    expect(ben.texts).toEqual(['asked Ben', 'Ben says']);
    expect(ben.reading.done).toBe(6);

    await say(answer('Ben says more', 'memory-2', 8));
    expect((await heard('ben', { from: ben.reading.through })).texts).toEqual(['asked Ben', 'Ben says', 'asked Ben again', 'Ben says more']);
    expect((await heard('ada', { from: ben.reading.through })).texts).toEqual([]);
  }));

  it('leaves out what only some of a meeting heard', async () => fresh(async () => {
    const [question, answer] = said(2);
    await addAndSave(newChat(chat), [question, { ...question, id: 'note', content: 'Only for me', notForAll: true }, answer]);
    await restartFlujo(chat);
    expect((await readUpkeepPart(chat))!.messages.map(({ content }) => content)).toEqual(['Fact 0.', 'Fact 1.']);
  }));

  it('never cuts a character in two', async () => fresh(async () => {
    await saveAsOlderFlujo(said(1, () => `a${'😀'.repeat(120_000)}`));
    const { read, finished } = await upkeep(text => text.isWellFormed());
    expect(finished).toBe(true);
    expect(read.get('m0')).toBe(`a${'😀'.repeat(120_000)}`);
  }));
});

it('leaves the advice on how many notes to write to the message of the run', () => {
  const { flowTemplate } = buildMaintainMemoryRoleBehaviorSlot('role', 'Role');
  const prompts = flowTemplate.nodes.map(({ data }) => String(data.properties?.promptTemplate ?? '')).join('\n');
  expect(prompts).toContain('remember');
  expect(prompts).not.toMatch(/\b(\d+|zero|one|two|three|four|five|ten)\b[^.]*\bmemories\b/i);
});

describe('a part an AI cannot read', () => {
  it.each([0, 7, 250, 498])('is found, passed over, and everything around it is read: message %i of 500', async (bad) => fresh(async () => {
    const messages = said(500, index => index === bad ? 'FORBIDDEN' : `Fact ${index}.`);
    await saveAsOlderFlujo(messages);
    const { read, passedOver, finished, runs } = await upkeep(text => !text.includes('FORBIDDEN'));
    expect(finished).toBe(true);
    expect(passedOver).toEqual([bad + 1]);
    expect([...read]).toEqual(messages.filter((_, index) => index !== bad).map(({ id, content }) => [id, content]));
    expect(runs).toBeLessThan(25);
  }));

  it('is only a small piece of a very long message', async () => fresh(async () => {
    const long = `${'word '.repeat(30_000)}FORBIDDEN${' word'.repeat(30_000)}`;
    await saveAsOlderFlujo(said(5, index => index === 2 ? long : `Fact ${index}.`));
    const { read, passedOver, finished } = await upkeep(text => !text.includes('FORBIDDEN'));
    expect(finished).toBe(true);
    expect(passedOver).toEqual([3]);
    expect(read.get('m2')!.length).toBeGreaterThan(long.length - 5_000);
    expect(read.get('m4')).toBe('Fact 4.');
  }));

  it('does not count when the AI is only away: everything is read once it is back', async () => fresh(async () => {
    const messages = said(300);
    await saveAsOlderFlujo(messages);
    for (const minutes of [1, 10, 60, 10 * 60, 24 * 60, 30 * 24 * 60]) {
      const { read, passedOver, runs } = await upkeep((_text, now) => now >= minutes * 60_000);
      expect(passedOver).toEqual([]);
      expect([...read.keys()]).toEqual(messages.map(({ id }) => id));
      expect(runs).toBeLessThan(60);
    }
  }));

  it('at the end of the chat waits until something is said after it', async () => fresh(async () => {
    const messages = said(3, index => index === 2 ? 'FORBIDDEN' : `Fact ${index}.`);
    await saveAsOlderFlujo(messages);
    expect(await upkeep(text => !text.includes('FORBIDDEN'), 12)).toMatchObject({ finished: false, passedOver: [] });
    await saveAsOlderFlujo([...messages, { id: 'm3', role: 'assistant', content: 'And on.', timestamp: 4 }]);
    const { read, passedOver } = await upkeep(text => !text.includes('FORBIDDEN'));
    expect(passedOver).toEqual([3]);
    expect([...read.keys()]).toEqual(['m0', 'm1', 'm3']);
  }));
});
