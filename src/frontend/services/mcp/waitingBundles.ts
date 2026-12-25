import { databaseOfThisPerson, endOf, resultOf } from '@/frontend/utils/deviceDatabase';

/** A bundle file somebody chose and did not add yet. It is sent to FLUJO under its id. */
export interface WaitingBundle {
  id: string;
  file: File;
}

const STORE = 'files';

async function inStore<Value>(mode: IDBTransactionMode, work: (files: IDBObjectStore) => IDBRequest<Value>): Promise<Value> {
  const opening = indexedDB.open(await databaseOfThisPerson('flujo-app-bundles'), 1);
  opening.onupgradeneeded = () => { opening.result.createObjectStore(STORE, { keyPath: 'id' }); };
  const database = await resultOf(opening);
  try {
    const transaction = database.transaction(STORE, mode);
    const [value] = await Promise.all([resultOf(work(transaction.objectStore(STORE))), endOf(transaction)]);
    return value;
  } finally {
    database.close();
  }
}

/** The bundles this browser keeps, in the order in which they were chosen. They outlive a reload of the page. */
export async function waitingBundles(): Promise<WaitingBundle[]> {
  const kept = await inStore<(WaitingBundle & { chosenAt: number })[]>('readonly', files => files.getAll());
  return kept.sort((one, other) => one.chosenAt - other.chosenAt).map(({ id, file }) => ({ id, file }));
}

export const keepBundle = (bundle: WaitingBundle): Promise<IDBValidKey> =>
  inStore('readwrite', files => files.put({ ...bundle, chosenAt: Date.now() }));

export const dropBundle = (id: string): Promise<undefined> => inStore('readwrite', files => files.delete(id));
