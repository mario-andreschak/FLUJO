import { StorageKey } from '@/shared/types/storage';
import { MASKED_STRING } from '@/shared/types/constants';
import { makeLocalRequest } from '../utils/localRequest';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  loadItem: async (key: string, fallback: unknown) => store.get(key) ?? fallback,
  inItemTurn: async (key: string, task: (save: (value: unknown) => Promise<void>) => unknown) => task(async value => { store.set(key, value); }),
}));
jest.mock('@/utils/encryption/secure', () => ({
  encryptWithPassword: async (value: string) => `v2:cipher-of-${value}`,
  isEncryptionInitialized: async () => true,
  initializeDefaultEncryption: async () => true,
  decryptWithPassword: async () => null,
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));

import { POST } from '@/app/api/env/route';

const stored = {
  API_KEY: { value: 'encrypted:original-ciphertext', metadata: { isSecret: true } },
  LABEL: { value: 'hello', metadata: { isSecret: false } },
};

function setAll(variables: Record<string, unknown>, extra: { renames?: Record<string, string>; remove?: unknown } = {}) {
  return POST(makeLocalRequest({ url: 'http://localhost:4200/api/env', body: { action: 'setAll', variables, ...extra } }));
}

beforeEach(() => {
  store.clear();
  store.set(StorageKey.GLOBAL_ENV_VARS, structuredClone(stored));
});

describe('renaming and removing global variables (#1509)', () => {
  it.each(['********', MASKED_STRING])('gives a renamed masked secret (%s) its stored value and keeps the old name', async (mask) => {
    const response = await setAll({ API_TOKEN: { value: mask, metadata: { isSecret: true } } }, { renames: { API_TOKEN: 'API_KEY' } });
    expect(response.status).toBe(200);
    expect(store.get(StorageKey.GLOBAL_ENV_VARS)).toEqual({ ...stored, API_TOKEN: stored.API_KEY });
  });

  it('keeps a renamed secret marked secret when the new name does not look secret', async () => {
    await setAll({ OPENAI: { value: '********', metadata: { isSecret: false } } }, { renames: { OPENAI: 'API_KEY' } });
    expect((store.get(StorageKey.GLOBAL_ENV_VARS) as Record<string, unknown>).OPENAI).toEqual(stored.API_KEY);
  });

  it('refuses a masked rename whose stored name is gone instead of saving nothing', async () => {
    const response = await setAll({ API_TOKEN: { value: '********', metadata: { isSecret: true } } }, { renames: { API_TOKEN: 'DELETED_ELSEWHERE' } });
    expect(response.status).toBe(409);
    expect(store.get(StorageKey.GLOBAL_ENV_VARS)).toEqual(stored);
  });

  it('removes listed names in the same write, unless the request saves them again', async () => {
    await setAll({ LABEL: { value: 'again', metadata: { isSecret: false } } }, { remove: ['API_KEY', 'LABEL', 42] });
    expect(store.get(StorageKey.GLOBAL_ENV_VARS)).toEqual({ LABEL: { value: 'again', metadata: { isSecret: false } } });
  });

  it('ignores renames of names it does not save', async () => {
    await setAll({ COPY: { value: 'x', metadata: { isSecret: false } } }, { renames: { ELSEWHERE: 'API_KEY' } });
    expect(Object.keys(store.get(StorageKey.GLOBAL_ENV_VARS) as object).sort()).toEqual(['API_KEY', 'COPY', 'LABEL']);
  });
});
