import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Model } from '@/shared/types/model';

const mockTryLoadModels = jest.fn<Promise<Model[] | null>, []>();
const mockFetchProviderModels = jest.fn();
jest.mock('@/frontend/services/model', () => ({
  modelService: {
    tryLoadModels: (...args: []) => mockTryLoadModels(...args),
    fetchProviderModels: (...args: unknown[]) => mockFetchProviderModels(...args),
  },
}));

import QuickChatModelControls from '@/frontend/components/Chat/QuickChatModelControls';

const MODELS: Model[] = [
  {
    id: 'model-gpt5',
    name: 'gpt-5',
    displayName: 'GPT-5',
    provider: 'openai',
    adapter: 'openai-responses',
    ApiKey: '',
    reasoningEffort: 'medium',
    supportsTools: true,
  },
  {
    id: 'model-gemini3',
    name: 'gemini-3-flash-preview',
    displayName: 'Gemini 3 Flash',
    provider: 'gemini',
    adapter: 'gemini',
    ApiKey: '',
    thinkingLevel: 'low',
    temperature: '0.4',
    supportsTools: true,
  },
  {
    id: 'model-gpt4o',
    name: 'gpt-4o',
    displayName: 'GPT-4o',
    provider: 'openai',
    adapter: 'openai',
    ApiKey: '',
    temperature: '0.2',
    maxTokens: 2048,
    supportsTools: true,
  },
  {
    id: 'model-codex',
    name: 'gpt-5-codex',
    displayName: 'Codex',
    provider: 'codex',
    adapter: 'codex-cli',
    ApiKey: '',
    supportsTools: true,
  },
  {
    id: 'model-group',
    name: 'group',
    displayName: 'Best available',
    provider: 'openai',
    adapter: 'openai',
    ApiKey: '',
    fallbackPolicy: { modelIds: ['model-gpt5', 'model-gemini3'], triggers: ['rate_limit'] },
  },
  {
    id: 'model-no-tools',
    name: 'text-only',
    displayName: 'Text Only',
    provider: 'openai',
    adapter: 'openai',
    ApiKey: '',
    supportsTools: false,
  },
];

describe('QuickChatModelControls', () => {
  beforeEach(() => {
    mockTryLoadModels.mockReset().mockResolvedValue(MODELS);
    mockFetchProviderModels.mockReset().mockResolvedValue([]);
  });

  it('switches the active model via the card picker and excludes tool-incapable models', async () => {
    const onChangeModel = jest.fn();
    render(
      <QuickChatModelControls
        modelId="model-gpt5"
        onChangeModel={onChangeModel}
        onChangeOverrides={jest.fn()}
      />,
    );

    const modelChip = await screen.findByTestId('quickchat-model-chip');
    await waitFor(() => expect(modelChip).toHaveTextContent('GPT-5'));

    fireEvent.click(modelChip);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Gemini 3 Flash')).toBeInTheDocument();
    expect(within(dialog).queryByText('Text Only')).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByText('Gemini 3 Flash'));
    expect(onChangeModel).toHaveBeenCalledWith('model-gemini3');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('updates reasoning effort for an OpenAI Responses model', async () => {
    const onChangeOverrides = jest.fn();
    render(
      <QuickChatModelControls
        modelId="model-gpt5"
        onChangeModel={jest.fn()}
        onChangeOverrides={onChangeOverrides}
      />,
    );

    const effortChip = await screen.findByTestId('quickchat-effort-chip');
    expect(effortChip).toHaveTextContent(/Balanced/i);
    expect(screen.queryByTestId('quickchat-thinking-chip')).not.toBeInTheDocument();

    fireEvent.click(effortChip);
    fireEvent.click(screen.getByRole('menuitem', { name: 'High' }));
    expect(onChangeOverrides).toHaveBeenCalledWith({ reasoningEffort: 'high' });

    expect(mockFetchProviderModels).not.toHaveBeenCalled();
  });

  it('offers Codex only the efforts its own list names, and its speed', async () => {
    mockFetchProviderModels.mockResolvedValue([
      { id: 'gpt-5-codex', name: 'gpt-5-codex', reasoningEfforts: ['low', 'high'], serviceTiers: ['priority'] },
    ]);
    const onChangeOverrides = jest.fn();
    render(<QuickChatModelControls modelId="model-codex" onChangeModel={jest.fn()} onChangeOverrides={onChangeOverrides} />);

    fireEvent.click(await screen.findByTestId('quickchat-effort-chip'));
    expect(await screen.findByRole('menuitem', { name: 'High' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Ultra' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Low' }));
    expect(onChangeOverrides).toHaveBeenCalledWith({ reasoningEffort: 'low' });

    fireEvent.click(screen.getByTestId('quickchat-priority-chip'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Priority (faster)' }));
    expect(onChangeOverrides).toHaveBeenLastCalledWith({ serviceTier: 'priority' });
  });

  it('offers a group of models the settings its members share', async () => {
    const onChangeOverrides = jest.fn();
    render(<QuickChatModelControls modelId="model-group" onChangeModel={jest.fn()} onChangeOverrides={onChangeOverrides} />);

    fireEvent.click(await screen.findByTestId('quickchat-effort-chip'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'High' }));
    expect(onChangeOverrides).toHaveBeenCalledWith({ reasoningEffort: 'high' });
    expect(screen.getByTestId('quickchat-thinking-chip')).toBeInTheDocument();
  });

  it('closes an open menu when a reply starts, and says when the settings can be changed', async () => {
    const props = { modelId: 'model-gpt5', onChangeModel: jest.fn(), onChangeOverrides: jest.fn() };
    const { rerender } = render(<QuickChatModelControls {...props} />);
    fireEvent.click(await screen.findByTestId('quickchat-effort-chip'));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    rerender(<QuickChatModelControls {...props} disabled disabledReason="Later" />);
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getAllByLabelText('Later').length).toBeGreaterThan(1);
    rerender(<QuickChatModelControls {...props} />);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('clears an effort override when Model default is chosen', async () => {
    const onChangeOverrides = jest.fn();
    render(
      <QuickChatModelControls
        modelId="model-gpt5"
        overrides={{ reasoningEffort: 'high' }}
        onChangeModel={jest.fn()}
        onChangeOverrides={onChangeOverrides}
      />,
    );

    const effortChip = await screen.findByTestId('quickchat-effort-chip');
    expect(effortChip).toHaveTextContent(/High/i);
    fireEvent.click(effortChip);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Default (Balanced)' }));
    expect(onChangeOverrides).toHaveBeenCalledWith(undefined);
  });

  it('updates thinking level for a Gemini 3 model', async () => {
    const onChangeOverrides = jest.fn();
    render(
      <QuickChatModelControls
        modelId="model-gemini3"
        onChangeModel={jest.fn()}
        onChangeOverrides={onChangeOverrides}
      />,
    );

    const thinkingChip = await screen.findByTestId('quickchat-thinking-chip');
    expect(screen.queryByTestId('quickchat-effort-chip')).not.toBeInTheDocument();

    fireEvent.click(thinkingChip);
    fireEvent.click(screen.getByRole('menuitem', { name: 'High' }));
    expect(onChangeOverrides).toHaveBeenCalledWith({ thinkingLevel: 'high' });
  });

  it('applies and resets creativity and max output tokens in the model settings popover', async () => {
    const onChangeOverrides = jest.fn();
    render(
      <QuickChatModelControls
        modelId="model-gpt4o"
        onChangeModel={jest.fn()}
        onChangeOverrides={onChangeOverrides}
      />,
    );

    const paramsChip = await screen.findByTestId('quickchat-params-chip');
    fireEvent.click(paramsChip);

    const tempInput = screen.getByRole('textbox', { name: /Creativity/i });
    const maxTokensInput = screen.getByRole('textbox', { name: /Max output tokens/i });

    fireEvent.change(tempInput, { target: { value: '7' } });
    fireEvent.change(maxTokensInput, { target: { value: '1.5' } });
    expect(screen.getByText('Enter a number from 0 to 2.')).toBeInTheDocument();
    expect(screen.getByText('Enter a whole number above 0.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply' })).toBeDisabled();

    fireEvent.change(tempInput, { target: { value: '0.8' } });
    fireEvent.change(maxTokensInput, { target: { value: '4096' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onChangeOverrides).toHaveBeenCalledWith({
      temperature: 0.8,
      maxTokens: 4096,
    });
  });
});
