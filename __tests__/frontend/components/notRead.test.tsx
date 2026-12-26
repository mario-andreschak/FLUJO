/** @jest-environment ./jest.environment.jsdom.cjs */
/** A page that could not be read says so with the same words everywhere, why, and comes back by itself. */
import type { ComponentType } from 'react';
import { render, screen } from '@testing-library/react';
import { ThemeProvider } from '@mui/material/styles';
import AgentsPage from '@/frontend/components/Agents/AgentsPage';
import AutomationsPage from '@/frontend/components/automations/AutomationsPage';
import AppsPage from '@/frontend/components/mcp/page/AppsPage';
import AiModelsPage from '@/frontend/components/models/page/AiModelsPage';
import UsagePage from '@/frontend/components/usage/UsagePage';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { reach } from '@/frontend/services/reach';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { installChangeStream } from '../../helpers/changeStream';

jest.mock('next/navigation', () => jest.requireActual('../navigationOfTheWindow').navigationOfTheWindow());
jest.mock('react-markdown', () => ({ __esModule: true, default: () => null }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/Chat/McpAppFrame', () => () => null);
jest.mock('@/frontend/contexts/AskFlujoContext', () => ({ useAskFlujoPage: jest.fn() }));
jest.mock('@/frontend/contexts/StorageContext', () => ({ useStorage: () => ({ globalEnvVars: {} }) }));

const pages: [string, ComponentType, string][] = [
  ['agents', AgentsPage, '/flows'],
  ['automations', AutomationsPage, '/automation/triggers'],
  ['apps', AppsPage, '/mcp'],
  ['AI models', AiModelsPage, '/models'],
  ['usage', UsagePage, '/statistics'],
];

const open = (Page: ComponentType, address: string) => {
  window.history.replaceState(null, '', address);
  installChangeStream();
  return render(<I18nProvider><ThemeProvider theme={createAppTheme('light')}><Page /></ThemeProvider></I18nProvider>);
};
const answer = (status: number, body: unknown) => {
  global.fetch = jest.fn(async () => ({ ok: false, status, headers: new Headers({ 'content-type': 'application/json' }), text: async () => JSON.stringify(body), json: async () => body }) as Response);
};
afterEach(() => jest.restoreAllMocks());

it.each(pages)('says it for the %s with the reason and a way to try again', async (_name, Page, address) => {
  answer(500, { error: 'boom' });
  open(Page, address);
  const title = await screen.findByText('This page could not be loaded.');
  expect(title.parentElement).toHaveTextContent('FLUJO ran into a problem (error 500). It keeps trying.');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
});

it.each(pages)('says nothing of its own for the %s while FLUJO does not answer at all, because the line above every page does', async (_name, Page, address) => {
  jest.spyOn(reach, 'is').mockReturnValue(false);
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); });
  open(Page, address);
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(screen.queryByText('This page could not be loaded.')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
});
