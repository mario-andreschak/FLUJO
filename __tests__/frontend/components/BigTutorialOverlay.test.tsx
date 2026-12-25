import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import BigTutorialOverlay from '@/frontend/components/Tour/BigTutorialOverlay';

const mockPush = jest.fn();
const mockNextBigTutorial = jest.fn(async () => {});
const mockRestartBigTutorial = jest.fn(async () => {});
const mockUseTour = jest.fn();

jest.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('@/frontend/contexts/TourContext', () => ({
  useTour: () => mockUseTour(),
}));

function tutorialState(overrides: Record<string, unknown> = {}) {
  return {
    isBigTutorialActive: true,
    bigTutorialProgress: {
      status: 'active',
      stepId: 'wait-for-first-answer',
      conversationId: 'conversation-1',
    },
    bigTutorialBusy: false,
    bigTutorialError: null,
    nextBigTutorial: mockNextBigTutorial,
    backBigTutorial: jest.fn(async () => {}),
    runBigTutorialAction: jest.fn(async () => {}),
    pauseBigTutorial: jest.fn(async () => {}),
    restartBigTutorial: mockRestartBigTutorial,
    ...overrides,
  };
}

describe('BigTutorialOverlay', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/chat?conversation=conversation-1');
    mockUseTour.mockReturnValue(tutorialState());
  });

  it('continues from a restored waiting step when Chat already finished', async () => {
    render(<><div data-chat="conversation-1" data-state="done" /><BigTutorialOverlay /></>);
    await waitFor(() => expect(mockNextBigTutorial).toHaveBeenCalled());
  });

  it('skips only the current step', () => {
    mockUseTour.mockReturnValue(tutorialState({ bigTutorialProgress: { status: 'active', stepId: 'plain-chat', conversationId: 'conversation-1' } }));
    render(<BigTutorialOverlay />);

    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));

    expect(mockNextBigTutorial).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each(['wait-for-first-answer', 'wait-for-second-answer'])('keeps %s on failure and offers recovery instead of success', async (stepId) => {
    const back = jest.fn();
    mockUseTour.mockReturnValue(tutorialState({
      bigTutorialProgress: { status: 'active', stepId, conversationId: 'conversation-1' },
      backBigTutorial: back,
    }));
    render(<><div data-chat="conversation-1" data-state="failed" /><BigTutorialOverlay /></>);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not finish');
    expect(screen.getByRole('button', { name: 'Skip' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry question' }));
    expect(back).toHaveBeenCalledTimes(1);
    expect(mockNextBigTutorial).not.toHaveBeenCalled();
  });

  it('goes on when a question that failed was answered after all', async () => {
    const chat = (state: string) => <><div data-chat="conversation-1" data-state={state} /><BigTutorialOverlay /></>;
    const { rerender } = render(chat('failed'));
    expect(await screen.findByRole('button', { name: 'Retry question' })).toBeEnabled();
    expect(mockNextBigTutorial).not.toHaveBeenCalled();
    rerender(chat('done'));
    await waitFor(() => expect(mockNextBigTutorial).toHaveBeenCalled());
  });

  it('does not mistake an old or unrelated completed conversation for the new answer', () => {
    render(<><div data-chat="conversation-1" data-state="working" /><div data-chat="other" data-state="done" /><BigTutorialOverlay /></>);
    expect(mockNextBigTutorial).not.toHaveBeenCalled();
  });

  it('goes on as soon as the step has the app, also when it had it before', async () => {
    window.history.replaceState({}, '', '/flows?flow=agent-1&mode=edit');
    mockUseTour.mockReturnValue(tutorialState({
      bigTutorialProgress: { status: 'active', stepId: 'connect-app', flowId: 'agent-1', recommendedServerName: 'Brave Search' },
    }));
    const { rerender } = render(<BigTutorialOverlay />);
    expect(screen.getByText('Use Brave Search')).toBeVisible();
    expect(mockNextBigTutorial).not.toHaveBeenCalled();
    rerender(<><div data-tutorial-app-added="Brave Search" /><BigTutorialOverlay /></>);
    await waitFor(() => expect(mockNextBigTutorial).toHaveBeenCalledTimes(1));
  });

  it('offers a confirmed fresh restart', () => {
    render(<BigTutorialOverlay />);

    fireEvent.click(screen.getByRole('button', { name: 'Restart from beginning' }));
    const dialog = screen.getByRole('dialog', { name: 'Start again from the beginning?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart tutorial' }));

    expect(mockRestartBigTutorial).toHaveBeenCalledTimes(1);
  });
});
