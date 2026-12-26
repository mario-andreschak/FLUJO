import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import AppFile from '@/frontend/components/mcp/page/AppFile';
import AppPrompt from '@/frontend/components/mcp/page/AppPrompt';
import type { TranslationKey, TranslationValues } from '@/frontend/i18n';
import { translate } from '@/frontend/i18n/messages';
import { mcpService } from '@/frontend/services/mcp';

const mockGerman = {
  t: (key: TranslationKey, values?: TranslationValues) => translate('de', key, values),
  formatNumber: String,
};
jest.mock('@/frontend/contexts/I18nContext', () => ({ useI18n: () => mockGerman }));

afterEach(() => jest.restoreAllMocks());

const refused = (errorCode?: string) => ({ success: false, error: 'English words', ...(errorCode ? { errorCode } : {}) });

it.each([
  ['GLOBAL_VARIABLE_NOT_SENT', 'Diese geschützte App bekommt keine globalen Variablen von FLUJO. Schreibe den Wert selbst statt ${global:…}.'],
  ['ISOLATION_RECONSENT_REQUIRED', /keine gültige Freigabe/],
  [undefined, 'English words'],
])('says why a protected app was not asked, in the chosen language: %s', async (code, text) => {
  jest.spyOn(mcpService, 'readResource').mockResolvedValue(refused(code));
  jest.spyOn(mcpService, 'getPrompt').mockResolvedValue(refused(code));
  const { unmount } = render(<AppFile serverName="shop" uri="file:///a" />);
  expect(await screen.findByText(text)).toBeInTheDocument();
  unmount();

  render(<AppPrompt serverName="shop" prompt={{ name: 'greet' }} />);
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText(text)).toBeInTheDocument();
});
