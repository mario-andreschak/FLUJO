import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Model } from '@/shared/types';

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn() };
let mockModels: Model[] = [];
const mockLoadModels = jest.fn(async () => mockModels);
const mockDeleteModel = jest.fn();
const mockTryLoadModels = jest.fn(async (): Promise<Model[] | null> => mockModels);

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/frontend/services/model', () => ({
  getModelService: () => ({ loadModels: mockLoadModels, tryLoadModels: mockTryLoadModels, deleteModel: mockDeleteModel }),
  modelService: { fetchProviderModels: jest.fn(async () => []) },
}));
let mockFlows: unknown[] = [];
jest.mock('@/frontend/services/flow', () => ({ flowService: { loadFlows: jest.fn(async () => mockFlows) } }));
jest.mock('@/frontend/components/models/list/ModelList', () => ({
  __esModule: true,
  default: ({ models, onDelete }: { models: Model[]; onDelete: (id: string) => Promise<void> }) => (
    <ul>
      {models.map(model => (
        <li key={model.id}>
          {model.displayName}
          <button onClick={() => void onDelete(model.id)}>Delete {model.displayName}</button>
        </li>
      ))}
    </ul>
  ),
}));
jest.mock('@/frontend/components/models/ModelConnectionWizard', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/Chat/QuickChatDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/shared/StickySearchBar', () => ({
  __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/frontend/hooks/useAutoFocusSearch', () => ({ useAutoFocusSearch: () => ({ current: null }) }));
jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => ({
    t: (key: string, values?: Record<string, string>) => (values ? `${key} ${Object.values(values).join(' ')}` : key),
    formatList: (values: string[]) => [...values].join(', '),
  }),
}));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));

import ModelClient from '@/app/models/ModelClient';

const model = { id: 'm1', provider: 'openai', name: 'gpt-fixture', displayName: 'Fixture model', ApiKey: '********' } as Model;

async function deleteFixtureModel(clicks: number) {
  render(<ModelClient />);
  fireEvent.click(await screen.findByRole('button', { name: 'Delete Fixture model' }));
  const dialog = await screen.findByRole('dialog', { name: /^common.deleteConfirm.title/ });
  expect(mockDeleteModel).not.toHaveBeenCalled();
  const confirm = within(dialog).getByRole('button', { name: 'models.card.deleteAria' });
  await act(async () => {
    for (let click = 1; click <= clicks; click += 1) fireEvent.click(confirm, { detail: click });
  });
}

describe('deleting a model (#1509)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockModels = [model];
    mockFlows = [];
    mockDeleteModel.mockImplementation(async () => {
      mockModels = [];
      return { success: true };
    });
  });

  it('deletes once when the red Delete button is double-clicked', async () => {
    let finishDelete!: () => void;
    const deleting = new Promise<void>((resolve) => { finishDelete = resolve; });
    mockDeleteModel.mockImplementation(async () => {
      await deleting;
      mockModels = [];
      return { success: true };
    });
    await deleteFixtureModel(2);
    finishDelete();
    await waitFor(() => expect(screen.queryByText('Fixture model')).not.toBeInTheDocument());
    expect(mockDeleteModel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('models.deleteFailed')).not.toBeInTheDocument();
  });

  it('says so when the model could not be deleted and is still there', async () => {
    mockDeleteModel.mockResolvedValue({ success: false, error: 'disk busy' });
    await deleteFixtureModel(1);
    expect(await screen.findByText('models.deleteFailed')).toBeInTheDocument();
  });

  it('keeps the list and says so when the delete and the reload both fail', async () => {
    mockDeleteModel.mockResolvedValue({ success: false, error: 'server restarting' });
    mockTryLoadModels.mockResolvedValueOnce(null);
    await deleteFixtureModel(1);
    expect(await screen.findByText('models.deleteFailed')).toBeInTheDocument();
    expect(screen.getByText('Fixture model')).toBeInTheDocument();
  });

  it('names the fallback policy that keeps the model from being deleted', async () => {
    const policy = { id: 'p1', provider: 'openai', name: 'policy', displayName: 'Night shift', fallbackPolicy: { modelIds: ['m1'] } } as unknown as Model;
    mockModels = [model, policy];
    mockDeleteModel.mockResolvedValue({ success: false, error: 'Remove this model from its fallback policies before deleting it' });
    await deleteFixtureModel(1);
    expect(await screen.findByText('models.deleteInPolicy Night shift')).toBeInTheDocument();
  });

  it('stays quiet when the model is already gone', async () => {
    mockDeleteModel.mockImplementation(async () => {
      mockModels = [];
      return { success: false, error: 'The model no longer exists or has already been deleted' };
    });
    await deleteFixtureModel(1);
    await waitFor(() => expect(screen.queryByText('Fixture model')).not.toBeInTheDocument());
    expect(screen.queryByText('models.deleteFailed')).not.toBeInTheDocument();
  });
});
