/** @jest-environment ./jest.environment.jsdom.cjs */
import { createRef } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReadingColumn } from '@/frontend/chat/talk/ReadingColumn';
import type { ReadingColumnProps, TalkHandle, TalkSlot, TalkStep } from '@/frontend/chat/talk/types';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { OwnMessage } from '@/frontend/chat/store';
import type { Matter } from '@/shared/types/chatPage';
import { needsRightText } from '@/shared/types/mcp/appUse';
import { valueWaitsText } from '@/shared/types/valuePlaces';
import { answers, asks, calls, pagesOf, results } from './talkFixtures';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
const markdown = jest.fn(({ children }: { children: string }) => children);
jest.mock('react-markdown', () => ({ __esModule: true, default: (props: { children: string }) => markdown(props) }));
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
        onLetGo={() => {}}
        onPlace={() => {}}
        onSeen={() => {}}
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
  it('names the files that did not go to the outside agent that answers', () => {
    show({ pages: pagesOf([asks('1', 'Look at it'), answers('2', 'I see nothing.', { filesLeftOut: [{ type: 'file', name: 'plan.dwg' }, { type: 'audio' }] })]) });
    expect(screen.getByText('This agent does not take files of this kind. Not sent: plan.dwg, a recording')).toBeTruthy();
  });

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

  it('gives every card its place', () => {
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

  it('does not fold away the view of an app that a step shows', () => {
    const view = { ui: { uri: 'ui://map', serverName: 'maps' } };
    show({
      pages: pagesOf([asks('1'), calls('2', 'a', 'show_map'), results('3', 'a', 'ok', view), calls('4', 'b'), results('5', 'b'), answers('6')]),
      renderSlot: slot => <p>{`card ${slot.kind}`}</p>,
    });
    expect(screen.getByRole('button', { name: /2 steps/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('card app')).toBeTruthy();
  });

  it('reads only the end of an answer again while it is written', () => {
    const run = { id: 'r', startedAt: 1000, steps: [] };
    const written = (text: string) => ({ run, open: answers('9', text) });
    const { change } = show({ pages: pagesOf([...worked, asks('8')]), ...written('One.\n\nTwo.\n\nThr') });
    markdown.mockClear();
    for (const end of ['Three', 'Three.', 'Three. And']) change(written(`One.\n\nTwo.\n\n${end}`));
    expect(markdown.mock.calls.map(([{ children }]) => children)).toEqual(['Three', 'Three.', 'Three. And']);
  });

  it('goes to a step that is folded while the agent works, and opens only what is needed, once', () => {
    const talk = createRef<TalkHandle>();
    const steps = Array.from({ length: 6 }, (_, at) => [calls(`${at * 2 + 2}`, `c${at}`), results(`${at * 2 + 3}`, `c${at}`)]).flat();
    const { onUnfold, change } = show({ ref: talk, pages: pagesOf([asks('1'), ...steps]), run: { id: 'r', startedAt: 1000, steps: [] } });
    let unfolded: ReadonlySet<string> = new Set();
    onUnfold.mockImplementation(id => {
      unfolded = new Set([...unfolded, id]);
      change({ unfolded });
    });
    act(() => talk.current!.goTo('4'));
    expect(document.querySelector('[data-message~="4"]')).toBeTruthy();
    expect(onUnfold.mock.calls).toEqual([['steps:c0', true]]);
  });

  it('says that the steps of a helper go on while the step that asked it does', () => {
    const helped = [asks('1'), calls('2', 'a', 'call_subflow_tester')];
    show({
      pages: pagesOf(helped),
      run: { id: 'r', startedAt: 1000, steps: [{ id: 'lane', toolName: 'subflow', startedAt: 2000, state: 'working', helperChat: 'h' }] },
      helpers: new Map([['h', [asks('1'), calls('2', 'x', 'bash__run', { command: 'npm test' })]]]),
      unfolded: new Set(['step:a']),
    });
    const step = screen.getByText('Ran npm test').closest('li')!;
    expect(within(step).getByText('still working')).toBeTruthy();
    expect(screen.queryByText('stopped')).toBeNull();
  });

  it('shows what the page adds to an opened step', () => {
    show({ unfolded: new Set(['1', 'step:a']), renderStep: (step: TalkStep) => <p>{`result: ${step.result?.content}`}</p> });
    expect(screen.getByText('result: ok')).toBeTruthy();
  });

  it('says in plain words why an app did nothing for this person', () => {
    show({ unfolded: new Set(['1']), pages: pagesOf([asks('1'), calls('2', 'a', 'bash__run'), results('3', 'a', `Error: ${needsRightText('bash')}`), answers('4', 'I went on without it.')]) });
    expect(screen.getByText(/This app reaches every file on the computer it runs on\. Only people who may use that computer/)).toBeTruthy();
    expect(screen.queryByText(/Go on without it, and say so/)).toBeNull();
  });

  it('says in plain words that a shared value waits for a yes', () => {
    const waits = valueWaitsText('CRM_KEY', { kind: 'app', name: 'crm', address: 'https://crm.example' });
    show({ unfolded: new Set(['1']), pages: pagesOf([asks('1'), calls('2', 'a', 'crm__read'), results('3', 'a', `Error: ${waits}`), answers('4', 'I went on without it.')]) });
    expect(screen.getByText(/The shared value “CRM_KEY” was not sent to “crm” \(https:\/\/crm\.example\)/)).toBeTruthy();
  });

  it('says what became of a message of the person, and lets them act on one that failed', () => {
    const { change, onAction } = show({ own: [own('sending')] });
    const message = screen.getByText('And now?').closest<HTMLElement>('[data-message]')!;
    expect(within(message).getByText('Sending')).toBeTruthy();
    fireEvent.click(within(message).getByRole('button', { name: 'Take back' }));
    expect(onAction.mock.calls.splice(0)).toEqual([['take-back', 'mine']]);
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
