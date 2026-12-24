const mockRecords = new Map<string, MemoryItem>();
const saveMemoryItemMock = jest.fn();
const withPersonaDomainMutationMock = jest.fn();
const assertActivationPolicyMock = jest.fn();

jest.mock('@/backend/services/enduringAgents/store', () => ({
  getMemoryItem: async (_personaId: string, id: string) => mockRecords.get(id) ?? null,
  saveMemoryItem: (...args: unknown[]) => saveMemoryItemMock(...args),
  saveMemoryItems: async (_personaId: string, values: unknown[]) => {
    for (const value of values) await saveMemoryItemMock(value);
  },
}));

jest.mock('@/backend/services/enduringAgents/domainMutation', () => ({
  withPersonaDomainMutation: (...args: unknown[]) => withPersonaDomainMutationMock(...args),
}));

jest.mock('@/backend/services/enduringAgents/memoryKernel', () => ({
  assertActivationPolicy: (...args: unknown[]) => assertActivationPolicyMock(...args),
}));

import { mergeDuplicateMemories } from '@/backend/services/enduringAgents/memoryBackfill';
import type { MemoryItem, Persona } from '@/shared/types/enduringAgent';

const NOW = 20_000;

function memory(
  id: string,
  sourceIds: string[],
  overrides: Partial<MemoryItem> = {},
): MemoryItem {
  return {
    schemaVersion: 1,
    id,
    personaId: 'persona-1',
    kind: 'semantic',
    scope: 'persona',
    status: 'active',
    content: 'the release branch is stable',
    confidence: 0.5,
    importance: 0.5,
    sourceRefs: sourceIds.map((sourceId) => ({
      kind: 'user_statement',
      id: sourceId,
      observedAt: NOW,
    })),
    trust: 'explicit_user',
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('merging stored duplicates (issue #465)', () => {
  let persona: Persona;

  beforeEach(() => {
    jest.clearAllMocks();
    persona = {
      id: 'persona-1',
      coreMemoryItemIds: [],
      updatedAt: NOW,
    } as unknown as Persona;
    mockRecords.clear();

    saveMemoryItemMock.mockImplementation(async (record: MemoryItem) => {
      mockRecords.set(record.id, record);
      return record;
    });
    withPersonaDomainMutationMock.mockImplementation(
      async (
        _personaId: string,
        _options: unknown,
        task: (context: {
          persona: Persona;
          updatePersona: (next: Persona) => Promise<Persona>;
        }) => Promise<unknown>,
      ) => task({
        persona,
        updatePersona: async (next) => {
          persona = next;
          return next;
        },
      }),
    );
  });

  it('reinforces one survivor, retires siblings, and is idempotent on rerun', async () => {
    mockRecords.set('survivor', memory('survivor', ['source-a'], { createdAt: NOW - 10 }));
    mockRecords.set('sibling', memory('sibling', ['source-b']));

    const found = [...mockRecords.values()];

    await expect(mergeDuplicateMemories('persona-1', found, NOW + 1)).resolves.toBe(1);

    expect(mockRecords.get('survivor')).toMatchObject({
      confidence: 0.55,
      importance: 0.52,
      backfillMerge: {
        version: 1,
        memberIds: ['sibling', 'survivor'],
      },
    });
    expect(mockRecords.get('survivor')?.sourceRefs).toHaveLength(2);
    expect(mockRecords.get('sibling')).toMatchObject({
      status: 'forgotten',
      backfillMergedInto: 'survivor',
    });

    saveMemoryItemMock.mockClear();
    await expect(mergeDuplicateMemories('persona-1', found, NOW + 2)).resolves.toBe(0);

    expect(saveMemoryItemMock).not.toHaveBeenCalled();
    expect(mockRecords.get('survivor')?.confidence).toBe(0.55);
  });

  it('finishes a partial retirement without reinforcing the marked survivor twice', async () => {
    mockRecords.set('survivor', memory('survivor', ['source-a', 'source-b'], {
      confidence: 0.55,
      importance: 0.52,
      createdAt: NOW - 10,
      backfillMerge: {
        version: 1,
        memberIds: ['sibling', 'survivor'],
        mergedAt: NOW,
      },
    }));
    mockRecords.set('sibling', memory('sibling', ['source-b']));

    await expect(mergeDuplicateMemories('persona-1', [...mockRecords.values()], NOW + 1)).resolves.toBe(1);

    expect(mockRecords.get('survivor')?.confidence).toBe(0.55);
    expect(mockRecords.get('sibling')).toMatchObject({
      status: 'forgotten',
      backfillMergedInto: 'survivor',
    });
    expect(saveMemoryItemMock).toHaveBeenCalledTimes(1);
  });

  it('keeps every open contradiction of the retired note on the remaining one', async () => {
    mockRecords.set('survivor', memory('survivor', ['source-a'], { createdAt: NOW - 10 }));
    mockRecords.set('sibling', memory('sibling', ['source-b'], { conflictsWith: ['other'] }));

    await mergeDuplicateMemories('persona-1', [...mockRecords.values()], NOW + 1);

    expect(mockRecords.get('survivor')?.conflictsWith).toEqual(['other']);
  });

  it('leaves an overflowing provenance component entirely unchanged', async () => {
    const sourceIds = Array.from({ length: 65 }, (_, index) => `source-${index}`);
    mockRecords.set('survivor', memory('survivor', sourceIds.slice(0, 33), { createdAt: NOW - 10 }));
    mockRecords.set('sibling', memory('sibling', sourceIds.slice(33)));

    await expect(mergeDuplicateMemories('persona-1', [...mockRecords.values()], NOW + 1)).resolves.toBe(0);

    expect(saveMemoryItemMock).not.toHaveBeenCalled();
    expect(mockRecords.get('sibling')?.status).toBe('active');
  });
});
