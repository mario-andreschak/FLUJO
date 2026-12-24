import { act, fireEvent, render, screen } from '@testing-library/react';
import Help from '@/frontend/components/Help';

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter, usePathname: () => '/docs' }));
const mockSendMessage = jest.fn();
jest.mock('@/frontend/chat/api', () => ({ createChatPageApi: () => ({ sendMessage: mockSendMessage }) }));
jest.mock('@/frontend/components/BugReport/BugReportButton', () => ({ __esModule: true, default: () => <button>Report a bug</button> }));
const mockTour = {
  startTour: jest.fn(), canStartTour: true, startBigTutorial: jest.fn(), resumeBigTutorial: jest.fn(), restartBigTutorial: jest.fn(),
  bigTutorialProgress: { status: 'not-started' }, isBigTutorialActive: false,
};
jest.mock('@/frontend/contexts/TourContext', () => ({ useTour: () => mockTour }));

beforeEach(() => {
  jest.clearAllMocks();
  window.location.hash = '';
});

const ask = (text: string) => {
  const box = screen.getByRole('textbox', { name: 'Ask FLUJO' });
  fireEvent.change(box, { target: { value: text } });
  return act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
};

it('starts a chat with the helper of FLUJO and opens it', async () => {
  mockSendMessage.mockResolvedValue({});
  render(<Help />);
  expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
  await ask(' How do I add an app? ');
  const [chat, message] = mockSendMessage.mock.calls[0];
  expect(message).toMatchObject({
    text: 'How do I add an app?', setup: { answerer: { kind: 'agent', id: 'default-agent-flujo' } },
  });
  expect(mockRouter.push).toHaveBeenCalledWith(`/chat?conversation=${chat}`);
});

it('keeps the question when it did not get through', async () => {
  mockSendMessage.mockRejectedValue(new Error('offline'));
  render(<Help />);
  await ask('How do I add an app?');
  expect(screen.getByRole('alert')).toHaveTextContent('It is still here');
  expect(screen.getByRole('textbox', { name: 'Ask FLUJO' })).toHaveValue('How do I add an app?');
  expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it('has five guides for the first week that lead to the page they are about', () => {
  render(<Help />);
  const guides = { 'Connect an AI model': '/models?add=1', 'Start a chat': '/chat', 'Connect an app': '/mcp', 'Make an agent': '/flows', 'Let it run by itself': '/automation/triggers' };
  for (const [name, href] of Object.entries(guides)) {
    fireEvent.click(screen.getByRole('button', { name }));
    expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === href)).toBe(true);
  }
});

it('starts the tour', () => {
  render(<Help />);
  fireEvent.click(screen.getByRole('button', { name: 'A walk through FLUJO' }));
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
