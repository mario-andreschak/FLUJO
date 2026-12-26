import { recallPersonaMemory, storeMemoryCandidate } from '@/backend/services/enduringAgents/memoryKernel';
import { findNotes, termsOf } from '@/backend/services/enduringAgents/memorySearch';
import { saveMemoryItems } from '@/backend/services/enduringAgents/store';
import { ENDURING_AGENT_SCHEMA_VERSION, type MemoryItem } from '@/shared/types/enduringAgent';
import { runWithWorkspace } from '@/utils/workspace';

import { createPersonaFromRole } from './fixtures/personaFactory';

const found = (query: string, notes: string[]) =>
  findNotes(termsOf(query), notes.map((content) => ({ content }))).map(({ note }) => note.content);

describe('looking for a note by its words', () => {
  it.each([
    ['allergy', 'The user is allergic to hazelnuts'],
    ['deliveries', 'The mill delivers on Tuesdays'],
    ['nut', 'The user is allergic to hazelnuts'],
    ['alergia', 'El usuario es alérgico a las avellanas'],
    ['entregar', 'El molino entrega los martes'],
    ['Allergie', 'Der Nutzer ist allergisch gegen Haselnüsse'],
    ['Lieferung', 'Die Mühle liefert dienstags'],
    ['Nüsse', 'Haselnüsse sind verboten'],
    ['allergie', 'La personne est allergique aux noisettes'],
    ['livraison', 'Le moulin livre: les livraisons sont le mardi'],
    ['allergia', 'La persona è allergica alle nocciole'],
    ['consegne', 'Il mulino consegna il martedì'],
    ['alergia', 'A pessoa é alérgica a avelãs'],
    ['entregas', 'O moinho entrega às terças'],
    ['过敏症', '用户对榛子过敏'],
    ['我不能吃什么', '用户不吃榛子'],
  ])('%s finds "%s"', (query, note) => {
    expect(found(query, ['Zebra 77', note])).toEqual([note]);
  });

  it.each([
    ['contract', 'Her contact is Ms Bell'],
    ['train', 'The trail is closed'],
    ['casa', 'El caso está abierto'],
    ['what is the user doing with it', 'It is what it is'],
  ])('%s does not find "%s"', (query, note) => {
    expect(found(query, [note])).toEqual([]);
  });

  it('counts a word more that is in few notes', () => {
    const notes = [...Array.from({ length: 50 }, (_, index) => ({ content: `Order ${index}` })), { content: 'Hollmann pays late' }];
    const hits = findNotes(termsOf('order Hollmann'), notes);
    expect(Math.max(...hits.at(-1)!.hits)).toBeGreaterThan(Math.max(...hits[0].hits));
  });

  it('takes the words as they are when a question has no others', () => {
    expect(found('not', ['Do not call', 'Call'])).toEqual(['Do not call']);
  });
});

describe('what an agent finds in its notes', () => {
  const QUESTIONS = [
    ['en', 'what must I never eat?', 'The user is allergic to hazelnuts', 'allergy'],
    ['de', 'Was darf ich niemals essen?', 'Der Nutzer ist allergisch gegen Haselnüsse', 'Allergie'],
    ['es', '¿Qué no puedo comer nunca?', 'El usuario es alérgico a las avellanas', 'alergia'],
  ];

  function note(personaId: string, index: number, overrides: Partial<MemoryItem>): MemoryItem {
    return {
      schemaVersion: ENDURING_AGENT_SCHEMA_VERSION, id: `note-${index}`, personaId, kind: 'semantic', scope: 'persona', status: 'active',
      content: `Customer ${index} eats at noon and must never be called, nunca, niemals`, confidence: 0.8, importance: 0.5,
      sourceRefs: [{ kind: 'user_statement', id: `source-${index}` }], trust: 'explicit_user', createdAt: 1, updatedAt: index + 1,
      ...overrides,
    };
  }

  async function agentWith(count: number, ...important: string[]): Promise<string> {
    const { persona } = await createPersonaFromRole({ name: 'Mira', idempotencyKey: `memory-search-${count}` });
    const others = Array.from({ length: count - important.length }, (_, index) => note(persona.id, index + important.length, index % 3 ? { content: `Shelf ${index} is empty` } : {}));
    for (const [place] of others.entries()) {
      if (place % 500 === 0) await saveMemoryItems(persona.id, others.slice(place, place + 500));
    }
    await saveMemoryItems(persona.id, important.map((content, index) => note(persona.id, index, { content, importance: 0.9 })));
    return persona.id;
  }

  it.each(QUESTIONS)('has the note about the allergy among 5 notes, asked in other words (%s)', (language, question, content) => (
    runWithWorkspace(`memory-search-5-${language}-${process.pid}`, async () => {
      const personaId = await agentWith(5, content);
      const { results, total, nextOffset } = await recallPersonaMemory(personaId, { query: question, limit: 50 });
      expect(results.find(({ item }) => item.content === content)).toMatchObject({ fits: false });
      expect(results).toHaveLength(5);
      expect({ total, nextOffset }).toEqual({ total: 5, nextOffset: undefined });
    })
  ));

  it('has it among 5,000 notes too, and every note can be reached', () => (
    runWithWorkspace(`memory-search-5000-${process.pid}`, async () => {
      const personaId = await agentWith(5_000, ...QUESTIONS.map(([, , content]) => content));
      for (const [, question, content, word] of QUESTIONS) {
        const byWord = await recallPersonaMemory(personaId, { query: word, limit: 50 });
        expect(byWord.results.filter(({ fits }) => fits).map(({ item }) => item.content)).toContain(content);

        const seen: MemoryItem[] = [];
        for (let offset: number | undefined = 0; offset !== undefined;) {
          const page = await recallPersonaMemory(personaId, { query: question, offset, limit: 50 });
          if (offset === 0) expect(page.results.find(({ item }) => item.content === content)).toMatchObject({ fits: false });
          seen.push(...page.results.map(({ item }) => item));
          offset = page.nextOffset;
        }
        expect(seen).toHaveLength(5_000);
        expect(new Set(seen.map(({ id }) => id)).size).toBe(5_000);
      }
    })
  ), 120_000);

  it('says how many notes wait for the person, and shows none of them', () => (
    runWithWorkspace(`memory-search-waiting-${process.pid}`, async () => {
      const personaId = await agentWith(2, 'The user is allergic to hazelnuts');
      await storeMemoryCandidate({
        personaId, kind: 'semantic', scope: 'persona', content: 'Flour comes from Hollmann Mill', confidence: 1, importance: 1,
        sourceRefs: [{ kind: 'user_statement', id: 'said' }], trust: 'explicit_user',
      });
      const { results, total, waiting } = await recallPersonaMemory(personaId, { query: 'flour', limit: 50 });
      expect({ total, waiting }).toEqual({ total: 2, waiting: 1 });
      expect(results.map(({ item }) => item.content)).not.toContain('Flour comes from Hollmann Mill');
    })
  ));
});
