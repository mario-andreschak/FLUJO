import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { mockUseAskFlujo, mockUseAskFlujoPage } from '@/frontend/__tests__/mocks/askFlujoContext';
import type { Model } from '@/shared/types';
import { modelService } from '@/frontend/services/model';

jest.mock('@/frontend/services/model', () => ({ modelService: { fetchProviderModels: jest.fn(async () => []) } }));

const mockRouter = { refresh: jest.fn(), push: jest.fn() };
const mockStorage = { globalEnvVars: {}, settings: {} };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => mockStorage }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({
  useAskFlujo: mockUseAskFlujo,
  useAskFlujoPage: mockUseAskFlujoPage,
}));
jest.mock('@/frontend/components/shared/PromptBuilder', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => null }));

import ModelModal from '@/frontend/components/models/modal';
import NodeProperties from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal/NodeProperties';
import { getNodeProperties } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/ProcessNodePropertiesModal/utils';

beforeEach(() => {
  jest.mocked(modelService.fetchProviderModels).mockResolvedValue([]);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('OpenAI-compatible reasoning effort UI (#1796)', () => {
  it('exposes Effort, Allowed effort values, and vLLM wire field on OpenAI-compatible models and restricts choices', async () => {
    const draft: Model = {
      id: 'vllm-qwen4',
      name: 'Qwen/Qwen4-235B',
      displayName: 'Velita Qwen4',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: 'http://127.0.0.1:8000/v1',
      ApiKey: 'test-key',
    };
    const onSave = jest.fn(async (saved: Model) => ({ success: true, model: saved }));
    render(
      <ThemeProvider theme={createTheme()}>
        <ModelModal open model={draft} onSave={onSave} onClose={jest.fn()} />
      </ThemeProvider>,
    );

    // Open Advanced settings section where Effort lives.
    const advancedToggle = screen.queryByRole('button', { name: /Advanced/i });
    if (advancedToggle) fireEvent.click(advancedToggle);

    const optionsInput = await screen.findByLabelText(/Allowed effort values/i);
    fireEvent.change(optionsInput, { target: { value: 'off, low, high, xhigh' } });

    // Effort dropdown offers ONLY Provider default + the 4 allowed values (no Medium / Max).
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /^Effort$/i }));
    const listbox = screen.getByRole('listbox');
    const optionTexts = within(listbox).getAllByRole('option').map(node => node.textContent);
    expect(optionTexts).toEqual(['Provider default', 'Off', 'Low', 'High', 'Extra high']);
    fireEvent.click(within(listbox).getByRole('option', { name: 'Extra high' }));

    // Select vLLM chat_template_kwargs wire format.
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Reasoning effort request field/i }));
    const wireListbox = screen.getByRole('listbox');
    fireEvent.click(within(wireListbox).getByRole('option', { name: /chat_template_kwargs\.reasoning_effort/i }));

    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({
      reasoningEffort: 'xhigh',
      reasoningEffortOptions: ['off', 'low', 'high', 'xhigh'],
      reasoningEffortWire: 'chat_template_kwargs',
    });
  });

  it('offers a per-node reasoning effort override restricted to the bound model\'s allowed values', () => {
    const handlePropertyChange = jest.fn();
    const properties = getNodeProperties(
      undefined,
      ['off', 'low', 'high', 'xhigh'],
      { off: 'Off', low: 'Low', high: 'High', xhigh: 'Extra high' },
    );

    render(
      <ThemeProvider theme={createTheme()}>
        <NodeProperties
          nodeData={{ properties: {} }}
          handlePropertyChange={handlePropertyChange}
          properties={properties}
        />
      </ThemeProvider>,
    );

    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Reasoning effort \(override\)/i }));
    const listbox = screen.getByRole('listbox');
    expect(within(listbox).getAllByRole('option').map(node => node.textContent)).toEqual([
      'Inherit from model',
      'Off',
      'Low',
      'High',
      'Extra high',
    ]);
    fireEvent.click(within(listbox).getByRole('option', { name: 'Extra high' }));
    expect(handlePropertyChange).toHaveBeenCalledWith('reasoningEffort', 'xhigh');
  });
});
