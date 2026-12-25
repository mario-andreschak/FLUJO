import { signedInPerson } from '@/frontend/services/sharedItems';
import { workspaceStorageKey } from '@/frontend/utils/workspaceSelection';

/** Several people may use one browser and one workspace. Nobody sees or sends what another one keeps in it. */
export async function databaseOfThisPerson(name: string): Promise<string> {
  const person = await signedInPerson();
  return workspaceStorageKey(person === undefined ? name : `${name}:${person}`);
}

export function resultOf<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function endOf(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
}
