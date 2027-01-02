import { act, fireEvent, render, screen, within } from '@testing-library/react';
import ApiReference from '@/frontend/components/Docs/ApiReference';
import Help from '@/frontend/components/Help';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { answerOf } from '../../helpers/browserParts';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, usePathname: () => '/docs' }));
const mockModels = jest.fn();
jest.mock('@/frontend/services/model', () => ({ modelService: { tryLoadModels: () => mockModels() } }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => <button>Report a problem</button> }));
const mockTour = {
  startTour: jest.fn(), canStartTour: true, startBigTutorial: jest.fn(), resumeBigTutorial: jest.fn(), restartBigTutorial: jest.fn(),
  bigTutorialProgress: { status: 'not-started' }, isBigTutorialActive: false,
};
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => mockTour }));

const originalFetch = global.fetch;
const sent = jest.fn();
const itsAgent = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  mockModels.mockResolvedValue([{ id: 'one', name: 'One', supportsTools: true }]);
  sent.mockReturnValue(answerOf({}));
  itsAgent.mockReturnValue({ isDeleted: false });
  global.fetch = (async (address: string, { method, body }: RequestInit = {}) => {
    if (address === '/api/flow/built-in') return answerOf(itsAgent(method));
    if (address === '/v1/chat/new-chat') return answerOf({ answerer: { kind: 'agent', id: 'default-agent-flujo', name: 'FLUJO' }, level: 'matters' });
    return sent(address, JSON.parse(body as string));
  }) as never;
  window.location.hash = '';
});
afterAll(() => { global.fetch = originalFetch; });

const ask = (text: string) => {
  const box = screen.getByRole('textbox', { name: 'Ask FLUJO' });
  fireEvent.change(box, { target: { value: text } });
  return act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
};

it('starts a chat with the helper of FLUJO and opens it', async () => {
  render(<Help />);
  expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
  await ask(' How do I add an app? ');
  expect(sent.mock.calls[0][1]).toMatchObject({
    text: 'How do I add an app?', setup: { answerer: { kind: 'agent', id: 'default-agent-flujo' }, level: 'matters' }, isTrial: true,
  });
  const [, chat] = /conversations\/([^/]+)\/messages/.exec(sent.mock.calls[0][0])!;
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat?conversation=${chat}`);
});

it('offers to bring its agent back when that is deleted, and asks it then', async () => {
  itsAgent.mockImplementation((method) => ({ isDeleted: method !== 'POST' }));
  render(<Help />);
  expect(await screen.findByText(/The agent FLUJO.*is deleted/)).toBeInTheDocument();
  sent.mockImplementation(() => {
    expect(itsAgent).toHaveBeenLastCalledWith('POST');
    return answerOf({});
  });
  await ask('How do I add an app?');
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/The agent FLUJO.*is deleted/)).not.toBeInTheDocument();
});

it('keeps the question when it did not get through', async () => {
  sent.mockReturnValueOnce(answerOf({ error: 'FLUJO starts' }, 503));
  render(<Help />);
  await ask('How do I add an app?');
  expect(screen.getByRole('alert')).toHaveTextContent('It is still here');
  expect(screen.getByRole('textbox', { name: 'Ask FLUJO' })).toHaveValue('How do I add an app?');
  expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
  expect(mockRouter.push).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask' })); });
  expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
});

it('leads to adding an AI model while none can answer', async () => {
  mockModels.mockResolvedValue([{ id: 'one', name: 'One', supportsTools: false }]);
  render(<Help />);
  expect(await screen.findByText(/FLUJO needs an AI model that thinks/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Add an AI model' })).toHaveAttribute('href', '/models?add=1');
  expect(screen.queryByRole('textbox', { name: 'Ask FLUJO' })).not.toBeInTheDocument();
});

it('follows the first week from a message to work that lasts', () => {
  render(<Help />);
  const guides = {
    'Start a chat': '/chat',
    'Make an agent': '/flows',
    'Connect an app': '/mcp',
    'Let it run by itself': '/automation/triggers',
    'Use another computer': '/fleet',
    'Come back after a few days': '/chat',
  };
  expect(screen.queryByRole('button', { name: 'Connect an AI model' })).not.toBeInTheDocument();
  for (const [name, href] of Object.entries(guides)) {
    fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === href)).toBe(true);
  }
});

it('leads to FLUJO on the phone', () => {
  render(<Help />);
  expect(within(screen.getByRole('region', { name: 'Use FLUJO on your phone' })).getByRole('link')).toHaveAttribute('href', '/phone');
});

it('starts the tour', () => {
  render(<Help />);
  fireEvent.click(screen.getByRole('button', { name: 'Start the tour' }));
  expect(mockTour.startTour).toHaveBeenCalledTimes(1);
});

it('leads links to the old list of addresses to their new place, and leaves its own parts alone', () => {
  window.location.hash = '#tour';
  const { unmount } = render(<Help />);
  expect(mockRouter.replace).not.toHaveBeenCalled();
  unmount();
  window.location.hash = '#flows';
  render(<Help />);
  expect(mockRouter.replace).toHaveBeenCalledWith('/docs/api#flows');
});

it.each([['en', 'Search the addresses…'], ['de', 'Adressen durchsuchen…']])(
  'finds the addresses for other programs by each name of a group on the page (%s)', async (locale, label) => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    render(<I18nProvider><ApiReference /></I18nProvider>);
    const box = await screen.findByLabelText(label);
    const groups = within(screen.getByRole('navigation')).getAllByRole('link').map(({ textContent }) => textContent!.replace(/ \(\d+\)$/, ''));
    expect(groups.length).toBeGreaterThan(10);
    for (const name of groups) {
      fireEvent.change(box, { target: { value: name } });
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  },
);
