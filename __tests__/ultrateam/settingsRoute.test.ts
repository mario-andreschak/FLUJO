/** @jest-environment node */
const saved = new Map<string, unknown>();
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: jest.fn(() => null) }));
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/ultrateam/teamRunner', () => ({}));
jest.mock('@/backend/services/ultrateam/teamView', () => ({}));
jest.mock('@/backend/services/ultrateam/teamStore', () => ({}));
jest.mock('@/utils/storage/backend', () => ({
  loadCollectionItem: jest.fn(async (_collection: string, id: string, fallback: unknown) => (saved.has(id) ? saved.get(id) : fallback)),
  saveCollectionItem: jest.fn(async (_collection: string, id: string, value: unknown) => { saved.set(id, value); }),
}));

import { GET, PUT } from '@/app/api/ultrateam/settings/route';

const put = (body: unknown) => PUT(new Request('http://localhost:4200/api/ultrateam/settings', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}));
const read = async () => (await GET(new Request('http://localhost:4200/api/ultrateam/settings'))).json();

describe('Ultrateam settings on a hosted FLUJO (FLUJO_HOSTED_CUSTOMER=1)', () => {
  beforeEach(() => { saved.clear(); delete process.env.FLUJO_HOSTED_CUSTOMER; });
  afterAll(() => { delete process.env.FLUJO_HOSTED_CUSTOMER; });

  it('lets the person allow outside workers without the switch', async () => {
    const response = await put({ outsideAllowed: true, outsideFolder: '/work' });
    expect(response.status).toBe(200);
    await expect(read()).resolves.toEqual({ outsideAllowed: true, outsideFolder: '/work' });
  });

  it('refuses to allow outside workers, in plain words, and still saves them off', async () => {
    process.env.FLUJO_HOSTED_CUSTOMER = '1';
    const refused = await put({ outsideAllowed: true });
    expect(refused.status).toBe(403);
    await expect(refused.json()).resolves.toEqual({
      code: 'hosted_customer_refused',
      error: expect.stringMatching(/^Outside workers \(Claude Code or Codex with full access to this computer\) are not available on this hosted FLUJO\./),
    });
    expect(saved.size).toBe(0);
    expect((await put({ outsideAllowed: false, outsideFolder: '/work' })).status).toBe(200);
  });

  it('reads outside workers as off when they were allowed before the switch', async () => {
    await put({ outsideAllowed: true, outsideFolder: '/work' });
    process.env.FLUJO_HOSTED_CUSTOMER = '1';
    await expect(read()).resolves.toEqual({ outsideAllowed: false, outsideFolder: '/work' });
  });
});
