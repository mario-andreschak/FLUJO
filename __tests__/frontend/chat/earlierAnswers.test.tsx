/** @jest-environment ./jest.environment.jsdom.cjs */
/** The bar above the answer of an automation, against a server that is played. */
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { EarlierAnswers } from '@/frontend/chat/EarlierAnswers';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { ModelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { letTheBrowserMeasure } from '../../helpers/browserParts';
import { installChangeStream } from '../../helpers/changeStream';
import { entry, run } from '../automations/automations';
import { settle } from './chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from './standInServer';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

const wait = (milliseconds?: number) => act(() => settle(milliseconds));
const click = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await wait(); };
let list: jest.SpyInstance;
beforeAll(async () => {
  letTheBrowserMeasure();
  await import('@/frontend/chat/EarlierRuns');
});
beforeEach(() => {
  jest.useFakeTimers();
  installChangeStream();
  jest.spyOn(flowService, 'loadFlows').mockResolvedValue([]);
  jest.spyOn(flowService, 'readFlows').mockResolvedValue([]);
  jest.spyOn(personasService, 'list').mockResolvedValue([]);
  jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([]);
  jest.spyOn(ModelService.prototype, 'tryLoadModels').mockResolvedValue([]);
  jest.spyOn(plannedExecutionsService, 'loadRuns').mockResolvedValue({ runs: [run('broken', { status: 'error', interrupted: true })], older: null });
  list = jest.spyOn(plannedExecutionsService, 'list').mockResolvedValue({ paused: false, executions: [entry('mail')] });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function openBar(more: { isGone?: true } = {}) {
  const server = new StandInServer();
  const runOf = (answer: string) => ({ title: 'Mail', source: 'schedule' as const, plannedExecutionId: 'mail', automation: { tell: 'always' as const, newest: 'second', answer, ...more } });
  server.addChat({ id: 'first', ...runOf('Two letters.') });
  server.addChat({ id: 'second', ...runOf('No letters.') });
  const store = createChatStore(new StandInNetwork(server).api(), new StandInDevice().storage());
  const onOpen = jest.fn();
  render(<I18nProvider><ChatStoreProvider create={() => store}><EarlierAnswers chatId="second" onOpen={onOpen} /></ChatStoreProvider></I18nProvider>);
  await wait();
  return { onOpen };
}

it('says that the earlier answers could not be read, and shows them when they can be', async () => {
  list.mockRejectedValue(new Error('gone'));
  await openBar();
  await click('Earlier answers');
  expect(await screen.findByText('The automations could not be loaded.')).toBeInTheDocument();
  list.mockResolvedValue({ paused: false, executions: [entry('mail')] });
  await click('Try again');
  expect(screen.getByRole('button', { name: /Stopped halfway|broken off|interrupted/i })).toBeInTheDocument();
});

it('stays open and says why when a run could not be started again', async () => {
  jest.spyOn(plannedExecutionsService, 'runNow').mockResolvedValue({ success: false, error: 'HTTP 409' });
  await openBar();
  await click('Earlier answers');
  await click(/Stopped halfway|broken off|interrupted/i);
  await click('Run again');
  expect(screen.getByText('It could not be started.')).toBeInTheDocument();
});

it('keeps the way to the chats of an automation that was deleted', async () => {
  list.mockResolvedValue({ paused: false, executions: [] });
  const { onOpen } = await openBar({ isGone: true });
  expect(screen.queryByRole('link', { name: 'Show the automation' })).not.toBeInTheDocument();
  await click('Earlier answers');
  expect(screen.getByText('This automation was deleted. The chats it made are still here.')).toBeInTheDocument();
  await click(/Two letters\./);
  expect(onOpen).toHaveBeenCalledWith('first');
});
