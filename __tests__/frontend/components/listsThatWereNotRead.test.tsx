/** @jest-environment ./jest.environment.jsdom.cjs */

import type { ComponentType } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@mui/material/styles';
import { SetupServicesContext, createSetupServices } from '@/frontend/chat/setup/services';
import AgentsPage from '@/frontend/components/Agents/AgentsPage';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import AppsPage from '@/frontend/components/mcp/page/AppsPage';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { installChangeStream } from '../../helpers/changeStream';

jest.mock('next/navigation', () => {
  let navigation: ReturnType<typeof import('../navigationOfTheWindow').navigationOfTheWindow> | undefined;
  const get = () => navigation ??= jest.requireActual<typeof import('../navigationOfTheWindow')>('../navigationOfTheWindow').navigationOfTheWindow();
  return {
    useRouter: () => get().useRouter(), usePathname: () => get().usePathname(), useSearchParams: () => get().useSearchParams(),
  };
});
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));

beforeAll(() => {
  global.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => { installChangeStream(); });

it.each<[string, string, ComponentType]>([
  ['agents', '/flows', AgentsPage],
  ['automations', '/automation/triggers', AutomationsPage],
  ['apps', '/mcp', AppsPage],
  ['AI models', '/models', AiModelsPage],
])('the page of the %s says why it has no list, and asks again', async (_name, address, Page) => {
  const refused = { ok: false, status: 403, headers: { get: () => 'application/json' }, json: async () => ({ error: 'Host access is required.', code: 'HOST_ACCESS_REQUIRED' }) };
  const answer = jest.fn(async () => refused);
  global.fetch = answer as unknown as typeof fetch;
  window.history.replaceState(null, '', address);
  render(
    <I18nProvider>
      <ThemeProvider theme={createAppTheme('light')}>
        <SetupServicesContext.Provider value={createSetupServices()}><Page /></SetupServicesContext.Provider>
      </ThemeProvider>
    </I18nProvider>,
  );
  expect(await screen.findByText(/Only someone who may use the computer FLUJO runs on can do this\. An admin can allow it\./)).toBeInTheDocument();
  expect(screen.queryByText('Host access is required.')).not.toBeInTheDocument();
  const asked = answer.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(answer.mock.calls.length).toBeGreaterThan(asked));
});
