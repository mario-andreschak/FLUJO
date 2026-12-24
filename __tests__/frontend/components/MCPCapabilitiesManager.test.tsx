import { act, fireEvent, render, screen } from '@testing-library/react';
import { translate } from '@/frontend/i18n';
import type { TranslationKey, TranslationValues } from '@/frontend/i18n';

const mockService = {
  listServerResources: jest.fn(),
  listServerPrompts: jest.fn(),
  getServerStatus: jest.fn(async () => ({})),
  readResource: jest.fn(),
  getPrompt: jest.fn(),
  checkResourceListVersion: jest.fn(() => false),
  clearCapabilitiesCache: jest.fn(),
};
jest.mock('@/frontend/services/mcp', () => ({
  get mcpService() { return mockService; },
}));
jest.mock('@/frontend/contexts/I18nContext', () => ({
  useI18n: () => mockGerman,
}));
const mockGerman = {
  t: (key: TranslationKey, values?: TranslationValues) => translate('de', key, values),
  formatNumber: String,
};

import MCPCapabilitiesManager from '@/frontend/components/mcp/MCPCapabilitiesManager';
import { installChangeStream } from '../../helpers/changeStream';

const refused = (errorCode?: string) => ({ success: false, error: 'English words', ...(errorCode ? { errorCode } : {}) });

beforeEach(() => {
  mockService.listServerResources.mockResolvedValue({ resources: [{ uri: 'file:///a', name: 'notes' }], resourceTemplates: [] });
  mockService.listServerPrompts.mockResolvedValue({ prompts: [{ name: 'greet' }] });
});

it.each([
  ['GLOBAL_VARIABLE_NOT_SENT', 'Diese geschützte App bekommt keine globalen Variablen von FLUJO. Schreibe den Wert selbst statt ${global:…}.'],
  ['ISOLATION_RECONSENT_REQUIRED', /keine gültige Freigabe/],
  [undefined, 'English words'],
])('says why a protected app was not asked, in the chosen language: %s', async (code, text) => {
  mockService.readResource.mockResolvedValue(refused(code));
  mockService.getPrompt.mockResolvedValue(refused(code));
  const { unmount } = render(<MCPCapabilitiesManager serverName="shop" show="resources" />);
  fireEvent.click(await screen.findByText('notes'));
  expect(await screen.findByText(text)).toBeInTheDocument();
  unmount();

  render(<MCPCapabilitiesManager serverName="shop" show="prompts" />);
  await screen.findByText('greet');
  fireEvent.click(screen.getAllByRole('button').at(-1)!);
  expect(await screen.findByText(text)).toBeInTheDocument();
});

it('reads the resources again when the app says that they changed, and asks nothing while they stay the same', async () => {
  jest.useFakeTimers();
  try {
    const stream = installChangeStream();
    const passTime = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
    render(<MCPCapabilitiesManager serverName="shop" show="resources" />);
    await passTime(0);
    mockService.getServerStatus.mockClear();
    await stream.quiet(5 * 60_000, passTime);
    expect(mockService.getServerStatus).not.toHaveBeenCalled();

    mockService.checkResourceListVersion.mockReturnValueOnce(true);
    mockService.listServerResources.mockResolvedValue({ resources: [{ uri: 'file:///b', name: 'new notes' }], resourceTemplates: [] });
    await act(async () => { stream.changed('servers'); });
    await passTime(0);
    expect(screen.getByText('new notes')).toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});
