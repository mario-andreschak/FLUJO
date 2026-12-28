import { act, fireEvent, render, screen, within } from '@testing-library/react';
import Help from '@/frontend/components/Help';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, usePathname: () => '/docs' }));
const mockCreate = jest.fn();
jest.mock('@/frontend/services/chat', () => ({ chatService: { createConversation: (...sent: unknown[]) => mockCreate(...sent) } }));
const mockModels = jest.fn();
jest.mock('@/frontend/services/model', () => ({ modelService: { tryLoadModels: () => mockModels() } }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => <button>Report a problem</button> }));
const mockTour = {
  startTour: jest.fn(), canStartTour: true, startBigTutorial: jest.fn(), resumeBigTutorial: jest.fn(), restartBigTutorial: jest.fn(),
  bigTutorialProgress: { status: 'not-started' }, isBigTutorialActive: false,
};
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => mockTour }));

const originalFetch = global.fetch;
const answers = jest.fn();
const itsAgent = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({});
  mockModels.mockResolvedValue([{ id: 'one', name: 'One', supportsTools: true }]);
  answers.mockResolvedValue({ ok: true });
  itsAgent.mockReturnValue({ isDeleted: false });
  global.fetch = ((address: string, sent?: RequestInit) => address === '/api/flow/built-in'
    ? Promise.resolve({ ok: true, status: 200, headers: new Headers(), json: async () => itsAgent(sent?.method) }) : answers(address, sent)) as never;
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
  const [chat] = mockCreate.mock.calls[0];
  expect(chat).toMatchObject({ title: 'How do I add an app?', flowId: 'default-agent-flujo' });
  const [address, sent] = answers.mock.calls[0];
  expect(address).toBe('/v1/chat/completions');
  expect(JSON.parse(sent.body)).toMatchObject({
    messages: [{ role: 'user', content: 'How do I add an app?' }], metadata: { conversationId: chat.id, appendMessages: 'true' },
  });
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat?conversation=${chat.id}`);
});

it('offers to bring its agent back when that is deleted, and asks it then', async () => {
  itsAgent.mockImplementation((method) => ({ isDeleted: method !== 'POST' }));
  render(<Help />);
  expect(await screen.findByText(/The agent FLUJO.*is deleted/)).toBeInTheDocument();
  mockCreate.mockImplementation(async () => { expect(itsAgent).toHaveBeenLastCalledWith('POST'); });
  await ask('How do I add an app?');
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/The agent FLUJO.*is deleted/)).not.toBeInTheDocument();
});

it('keeps the question when it did not get through', async () => {
  answers.mockResolvedValueOnce({ ok: false, status: 503 });
  render(<Help />);
  await ask('How do I add an app?');
  expect(screen.getByRole('alert')).toHaveTextContent('It is still here');
  expect(screen.getByRole('textbox', { name: 'Ask FLUJO' })).toHaveValue('How do I add an app?');
  expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
  expect(mockRouter.push).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Ask' })); });
  expect(mockCreate).toHaveBeenCalledTimes(1);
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
