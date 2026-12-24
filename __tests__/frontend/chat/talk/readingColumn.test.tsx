/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { ReadingColumn } from '@/frontend/chat/talk/ReadingColumn';
import type { ReadingColumnProps, TalkSlot, TalkStep } from '@/frontend/chat/talk/types';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { OwnMessage } from '@/frontend/chat/store';
import type { Matter } from '@/shared/types/chatPage';
import { answers, asks, calls, pagesOf, results } from './talkFixtures';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.CSS = { escape: (text: string) => text } as typeof CSS;
});

const worked = [
  asks('1', 'Look at it'), calls('2', 'a', 'bash__run', { command: 'npm test' }, 'I run the tests.'), results('3', 'a'),
  answers('4', 'All is well', { changedFiles: [{ path: 'a.ts', status: 'M' }] }),
];

function show(props: Partial<ReadingColumnProps>) {
  const onAction = jest.fn();
  const onUnfold = jest.fn();
  const column = (more: Partial<ReadingColumnProps> = {}) => (
    <I18nProvider>
      <ReadingColumn
        pages={pagesOf(worked)}
        unfolded={new Set()}
        onReadBefore={() => {}}
        onReadAfter={() => {}}
        onReadAround={() => {}}
        onReadNewest={() => {}}
        onKeepPages={() => {}}
        onPlace={() => {}}
        onUnfold={onUnfold}
        onAction={onAction}
        {...props}
        {...more}
      />
    </I18nProvider>
  );
  const view = render(column());
  return { onAction, onUnfold, change: (more: Partial<ReadingColumnProps>) => view.rerender(column(more)) };
}

const own = (state: OwnMessage['state'], problem?: OwnMessage['problem']): OwnMessage => ({
  clientId: 'mine', text: 'And now?', acceptedAt: 9000, state, ...(problem ? { problem } : {}),
}) as OwnMessage;

describe('ReadingColumn', () => {
  it('folds finished work into one line that opens it', () => {
    const { onUnfold, change } = show({});
    expect(screen.queryByText('I run the tests.')).toBeNull();
    const line = screen.getByRole('button', { name: /1 step · 1 file changed/ });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(line);
    expect(onUnfold).toHaveBeenCalledWith('1', true);
    change({ unfolded: new Set(['1']) });
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('I run the tests.')).toBeTruthy();
    expect(screen.getByText('Ran npm test')).toBeTruthy();
  });

  it('gives every card its place, also inside folded work', () => {
    const slots: TalkSlot[] = [];
    const matter = { kind: 'question', id: 'q' } as Partial<Matter> as Matter;
    show({
      matters: [matter],
      renderSlot(slot) {
        slots.push(slot);
        return <p>{`card ${slot.kind}`}</p>;
      },
    });
    expect(screen.getByText('card files')).toBeTruthy();
    expect(screen.getByText('card matter')).toBeTruthy();
    expect(slots).toContainEqual({ kind: 'matter', id: 'q', matter });
  });

  it('shows what the page adds to an opened step', () => {
    show({ unfolded: new Set(['1', 'step:a']), renderStep: (step: TalkStep) => <p>{`result: ${step.result?.content}`}</p> });
    expect(screen.getByText('result: ok')).toBeTruthy();
  });

  it('says what became of a message of the person, and lets them act on one that failed', () => {
    const { change, onAction } = show({ own: [own('sending')] });
    const message = screen.getByText('And now?').closest<HTMLElement>('[data-message]')!;
    expect(within(message).getByText('Sending')).toBeTruthy();
    change({ own: [own('failed', { key: 'chat.page.messageRefused' } as OwnMessage['problem'])] });
    expect(message.isConnected).toBe(true);
    fireEvent.click(within(message).getByRole('button', { name: 'Try again' }));
    fireEvent.click(within(message).getByRole('button', { name: 'Edit' }));
    expect(onAction.mock.calls).toEqual([['try-again', 'mine'], ['edit', 'mine']]);
    change({ own: [own('delivered')] });
    expect(within(message).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('announces when the work begins, waits, stops and ends, but not how it found the chat', () => {
    const run = { id: 'r', startedAt: 1000, steps: [] };
    const { change } = show({ run });
    const state = () => screen.getAllByRole('status')[0].textContent;
    expect(state()).toBe('');
    change({ run, stopping: true });
    const stopping = state();
    change({ run: undefined });
    const done = state();
    change({ run });
    const working = state();
    change({ run, matters: [{ kind: 'question', id: 'q' } as Partial<Matter> as Matter] });
    expect(new Set([stopping, done, working, state(), '']).size).toBe(5);
  });
});
