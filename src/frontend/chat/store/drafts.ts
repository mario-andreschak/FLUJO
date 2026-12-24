import type { ChatDraft } from '@/shared/types/chatPage';

export interface DraftDatabase {
  readAll(): Promise<ChatDraft[]>;
  put(draft: ChatDraft): Promise<void>;
  delete(chat: string): Promise<void>;
}

export interface DraftChannel {
  post(draft: ChatDraft): void;
  subscribe(listener: (draft: ChatDraft) => void): () => void;
  close(): void;
}

function unavailableDatabase(): DraftDatabase {
  const unavailable = () => Promise.reject(new Error('IndexedDB is not available.'));
  return {
    readAll: unavailable,
    put: unavailable,
    delete: unavailable,
  };
}

export function createIndexedDbDraftDatabase(factory: IDBFactory | undefined = globalThis.indexedDB): DraftDatabase {
  if (!factory) return unavailableDatabase();

  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open('flujo-chat-page', 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('drafts')) database.createObjectStore('drafts', { keyPath: 'chat' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the draft database.'));
  });

  const complete = async (
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest,
  ): Promise<void> => {
    const database = await opened;
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('drafts', mode);
      const request = run(transaction.objectStore('drafts'));
      request.onerror = () => reject(request.error ?? new Error('Could not write the draft.'));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not write the draft.'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not write the draft.'));
    });
  };

  return {
    async readAll() {
      const database = await opened;
      return new Promise<ChatDraft[]>((resolve, reject) => {
        const transaction = database.transaction('drafts', 'readonly');
        const request = transaction.objectStore('drafts').getAll();
        request.onsuccess = () => resolve(request.result as ChatDraft[]);
        request.onerror = () => reject(request.error ?? new Error('Could not read the drafts.'));
        transaction.onerror = () => reject(transaction.error ?? new Error('Could not read the drafts.'));
      });
    },
    put: draft => complete('readwrite', store => store.put(draft)),
    delete: chat => complete('readwrite', store => store.delete(chat)),
  };
}

export function createDraftChannel(name = 'flujo-chat-drafts'): DraftChannel {
  if (typeof BroadcastChannel === 'undefined') {
    return {
      post: () => undefined,
      subscribe: () => () => undefined,
      close: () => undefined,
    };
  }
  const channel = new BroadcastChannel(name);
  const listeners = new Set<(draft: ChatDraft) => void>();
  channel.onmessage = event => {
    const draft = event.data as ChatDraft;
    for (const listener of listeners) listener(draft);
  };
  return {
    post: draft => channel.postMessage(draft),
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => channel.close(),
  };
}
