import type { Model } from '@/shared/types/model';
const values = new Map<string, unknown>();
let workspace = 'one';
let boundModel = '';
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async (key, fallback) => values.get(`${workspace}:${key}`) ?? fallback),
  saveItem: jest.fn(async (key, value) => { values.set(`${workspace}:${key}`, value); }),
}));
jest.mock('@/backend/services/flow', () => ({ flowService: {
  loadFlows: async () => [{ id: jest.requireActual('@/shared/flujoAgent').DEFAULT_FLUJO_AGENT_ID, nodes: [{ type: 'process', data: { properties: { boundModel } } }] }],
} }));
import { chooseAvatarWorkModel, readAvatarWorkModel } from '@/backend/services/avatar/workModel';

const brain: Model = { id: 'brain', name: 'sonnet', ApiKey: 'SECRET', supportsTools: true };
const other: Model = { id: 'other', name: 'gpt', displayName: 'The other one', ApiKey: '' };
const small: Model = { id: 'small', name: 'tiny', ApiKey: '', supportsTools: false };

describe('the AI of the World', () => {
  beforeEach(() => { values.clear(); workspace = 'one'; boundModel = ''; });

  it('is the one that answers new chats until somebody chooses another one', async () => {
    expect(await readAvatarWorkModel([small, brain, other])).toEqual({ modelId: 'brain', label: 'sonnet' });
    boundModel = 'other';
    expect(await readAvatarWorkModel([small, brain, other])).toEqual({ modelId: 'other', label: 'The other one' });
    await chooseAvatarWorkModel(brain);
    expect(await readAvatarWorkModel([small, brain, other])).toMatchObject({ modelId: 'brain' });
    workspace = 'two';
    expect(await readAvatarWorkModel([small, brain, other])).toMatchObject({ modelId: 'other' });
  });

  it('goes on with the chosen one after its key changed, and with another one after it was deleted', async () => {
    await chooseAvatarWorkModel(brain);
    expect(await readAvatarWorkModel([other, { ...brain, ApiKey: 'CHANGED' }])).toMatchObject({ modelId: 'brain' });
    expect(await readAvatarWorkModel([other, { ...brain, supportsTools: false }])).toMatchObject({ modelId: 'other' });
    expect(await readAvatarWorkModel([other])).toMatchObject({ modelId: 'other' });
  });

  it('is nobody as long as no AI can use apps', async () => {
    expect(await readAvatarWorkModel([small])).toBeNull();
  });
});
