import { FILE_RECORD_ID_RULE } from '@/shared/recordId';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Collection functions of the storage backend over a test's own map, with the id rule of the real files. */
export function collectionStorage(items: () => Map<string, unknown>) {
  const turns = new Map<string, Promise<unknown>>();
  const assertSafeCollectionId = (id: string) => {
    if (!FILE_RECORD_ID_RULE.pattern.test(id)) throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
  };
  const key = (collection: string, id: string) => {
    assertSafeCollectionId(id);
    return `${collection}/${id}`;
  };
  return {
    assertSafeCollectionId,
    saveCollectionItem: jest.fn(async (collection: string, id: string, value: unknown) => {
      items().set(key(collection, id), clone(value));
    }),
    loadCollectionItem: jest.fn(async (collection: string, id: string, fallback: unknown) => {
      const name = key(collection, id);
      return items().has(name) ? clone(items().get(name)) : fallback;
    }),
    deleteCollectionItem: jest.fn(async (collection: string, id: string) => {
      items().delete(key(collection, id));
    }),
    listCollectionItems: jest.fn(async (collection: string) => [...items()]
      .filter(([name]) => name.startsWith(`${collection}/`))
      .map(([, value]) => clone(value))),
    runInWriteChain: jest.fn((_key: string, task: () => Promise<unknown>) => task()),
    withStoredProcessLock: jest.fn((key: string, task: () => Promise<unknown>) => {
      const running = (turns.get(key) ?? Promise.resolve()).catch(() => undefined).then(task);
      turns.set(key, running);
      return running.finally(() => { if (turns.get(key) === running) turns.delete(key); });
    }),
  };
}
