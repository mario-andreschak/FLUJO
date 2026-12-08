import { StorageKey } from '@/shared/types/storage';
import { MASKED_STRING } from '@/shared/types/constants';
import { makeLocalRequest } from '../utils/localRequest';

const store = new Map<string, unknown>();
jest.mock('@/utils/storage/backend', () => ({
  saveItem: jest.fn(async (key: string, value: unknown) => { store.set(key, value); }),
  loadItem: jest.fn(async (key: string, fallback: unknown) => store.get(key) ?? fallback),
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

function setAll(variables: Record<string, unknown>, renames?: Record<string, string>) {
  return POST(makeLocalRequest({ url: 'http://localhost:4200/api/env', body: { action: 'setAll', variables, renames } }));
}

beforeEach(() => {
  store.clear();
  store.set(StorageKey.GLOBAL_ENV_VARS, structuredClone(stored));
});

describe('renaming global variables (#1509)', () => {
  it.each(['********', MASKED_STRING])('moves a masked secret (%s) to its new name and removes the old one', async (mask) => {
    const response = await setAll({ API_TOKEN: { value: mask, metadata: { isSecret: true } } }, { API_TOKEN: 'API_KEY' });
    expect(response.status).toBe(200);
    expect(store.get(StorageKey.GLOBAL_ENV_VARS)).toEqual({
      API_TOKEN: stored.API_KEY,
      LABEL: stored.LABEL,
    });
  });

  it('stores a renamed variable with its new value and removes the old name', async () => {
    await setAll({ GREETING: { value: 'hi', metadata: { isSecret: false } } }, { GREETING: 'LABEL' });
    expect(store.get(StorageKey.GLOBAL_ENV_VARS)).toEqual({
      API_KEY: stored.API_KEY,
      GREETING: { value: 'hi', metadata: { isSecret: false } },
    });
  });

  it('keeps the old name when the request also saves it, and ignores renames of names it does not save', async () => {
    await setAll(
      { LABEL: { value: 'hello', metadata: { isSecret: false } }, COPY: { value: 'x', metadata: { isSecret: false } } },
      { COPY: 'LABEL', ELSEWHERE: 'API_KEY' },
    );
    expect(Object.keys(store.get(StorageKey.GLOBAL_ENV_VARS) as object).sort()).toEqual(['API_KEY', 'COPY', 'LABEL']);
  });
});
