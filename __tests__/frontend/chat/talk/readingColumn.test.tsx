/** @jest-environment ./jest.environment.jsdom.cjs */
import { createRef } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ReadingColumn } from '@/frontend/chat/talk/ReadingColumn';
import type { ReadingColumnProps, TalkHandle, TalkSlot, TalkStep } from '@/frontend/chat/talk/types';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { OwnMessage } from '@/frontend/chat/store';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, Matter } from '@/shared/types/chatPage';
import { composeTriggerPrompt } from '@/shared/utils/automationMessage';
import { needsRightText } from '@/shared/types/mcp/appUse';
import { valueWaitsText } from '@/shared/types/valuePlaces';
import { answers, asks, calls, pagesOf, results } from './talkFixtures';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
const markdown = jest.fn(({ children }: { children: string }) => children);
jest.mock('react-markdown', () => ({ __esModule: true, default: (props: { children: string }) => markdown(props) }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeAll(letTheBrowserMeasure);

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
        chatId="chat"
        pages={pagesOf(worked)}
        unfolded={new Set()}
        onReadBefore={() => {}}
        onReadAfter={() => {}}
        onReadAround={() => {}}
        onReadFirst={() => {}}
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

  it('says in words why an automation ran, and shows what it was told as its message', () => {
    const at = new Date(2026, 4, 4, 12).getTime();
    const nextPlannedRun = new Date(2026, 4, 5, 8).toISOString();
    show({ pages: pagesOf([
      asks('1', composeTriggerPrompt('Say one word.', {}, { trigger: 'manual', nextPlannedRun }), { timestamp: at }),
      answers('2', 'Hello', { timestamp: at }),
    ]) });
    expect(screen.getByText(/^Started by hand · Next: May 5, 8:00\sAM$/)).toBeTruthy();
    const message = screen.getByText('Say one word.').closest<HTMLElement>('[data-message]')!;
    expect(message.textContent).not.toContain('Run info');
    const details = within(message).getByText('Details').closest('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText(/"nextPlannedRun"/)).toBeTruthy();
    fireEvent.focus(message);
    expect(within(message).queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('folds finished work into one line that opens it', () => {
    const { onUnfold, change } = show({});
    expect(screen.queryByText('I run the tests.')).toBeNull();
    const line = screen.getByRole('button', { name: /1 action · 1 file changed/ });
    expect(line.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(line);
    expect(onUnfold).toHaveBeenCalledWith('1', true);
    change({ unfolded: new Set(['1']) });
    expect(line.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('I run the tests.')).toBeTruthy();
    expect(screen.getByText('Ran npm test')).toBeTruthy();
  });

  it('shows the days in work of several days, once each and only what is seen', () => {
    const at = (day: number, hour = 9) => ({ timestamp: new Date(2026, 4, day, hour).getTime() });
    const read = (id: string, call: string, day: number, path = `${call}.ts`) => [
      { ...calls(id, call, 'read_file', { path }), ...at(day) }, results(`${id}r`, call, 'ok', at(day)),
    ];
    const pages = pagesOf([
      asks('1', 'Go', at(4)), ...read('2', 'a', 4), ...read('3', 'b', 5), ...read('4', 'c', 5), ...read('5', 'd', 7),
      answers('6', 'Done', at(7, 10)), asks('7', 'Thanks', at(7, 11)), asks('8', 'More', at(8)),
    ]);
    const dayMarks = () => [...document.querySelectorAll('.day')].map(({ textContent }) => /May \d/.exec(textContent!)?.[0]);
    const { change } = show({ pages });
    expect(dayMarks()).toEqual(['May 4', 'May 7', 'May 8']);
    change({ unfolded: new Set(['1']) });
    expect(dayMarks()).toEqual(['May 4', 'May 5', 'May 7', 'May 8']);
    expect(screen.getByText('Read 2 files')).toBeTruthy();
    expect(screen.getByText('Read d.ts')).toBeTruthy();
  });

  describe('the line at the end while the agent works', () => {
    const minute = 60_000;
    const line = () => document.querySelector('.workNow')?.textContent;
    const used = (message: FlujoChatMessage, totalTokens: number) => ({ ...message, usage: { promptTokens: totalTokens, completionTokens: 0, totalTokens } }) as FlujoChatMessage;
    const inTeam = (facts: Partial<ChatRun> = {}): ChatRun => ({
      id: 'r', startedAt: Date.now() - 4 * minute, heardAt: Date.now(), steps: [],
      answeredBy: { kind: 'agent', id: 'team', name: 'Shop', ais: [], apps: [], level: 'never', steps: { s1: 'The team' } }, at: { step: 's1', ai: 'Gemini' }, ...facts,
    });
    const working = [asks('1', 'Look at it'), used(calls('2', 'a', 'bash__run', { command: 'npm test' }), 12_000), results('3', 'a')];

    beforeEach(() => { jest.useFakeTimers({ now: new Date(2026, 4, 4, 12) }); });
    afterEach(() => { jest.useRealTimers(); });

    it('says what it does, which step it is, for how long and what it used', () => {
      const { change } = show({ pages: pagesOf(working), run: inTeam() });
      expect(line()).toBe('Thinking · The team · Gemini · 4 min · 12,000 tokens');
      change({ run: inTeam(), open: answers('9', 'It goes') });
      expect(line()).toBe('The team · 4 min · 12,000 tokens');
      change({ pages: pagesOf([...working, answers('9', 'It goes')]), run: inTeam(), open: undefined });
      expect(line()).toBe('The team · 4 min · 12,000 tokens');
      act(() => { jest.advanceTimersByTime(1000); });
      expect(line()).toMatch(/^Thinking · The team/);
      change({ run: inTeam(), stopping: true });
      expect(line()).toMatch(/^Stopping/);
      change({ pages: pagesOf([...working, used(answers('9', 'Done'), 300)]), run: undefined, stopping: false });
      expect(line()).toBeUndefined();
      expect(screen.getByRole('button', { name: /1 action · 12,300 tokens/ })).toBeTruthy();
    });

    it('counts on without painting a message again, once a minute after the first, and not while nobody sees it', () => {
      show({ pages: pagesOf(working), run: inTeam({ startedAt: Date.now() - 58_000 }), open: answers('9', 'It goes') });
      markdown.mockClear();
      const isAt = (time: string) => expect(line()).toBe(`The team · ${time} · 12,000 tokens`);
      isAt('58 sec');
      act(() => { jest.advanceTimersByTime(1000); });
      isAt('59 sec');
      act(() => { jest.advanceTimersByTime(1000); });
      isAt('1 min');
      const isSeen = jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      fireEvent(document, new Event('visibilitychange'));
      act(() => { jest.advanceTimersByTime(2 * minute); });
      isAt('1 min');
      isSeen.mockRestore();
      fireEvent(document, new Event('visibilitychange'));
      expect(line()).toMatch(/3 min/);
      expect(markdown).not.toHaveBeenCalled();
    });

    it('says calmly that nothing came for two minutes, and what it waits for when that is known', () => {
      const silent = { heardAt: Date.now() - 2 * minute };
      const { change } = show({ pages: pagesOf(working), run: inTeam(silent) });
      expect(line()).toMatch(/^Nothing new for 2 min · The team · .*4 min/);
      act(() => { jest.advanceTimersByTime(minute); });
      expect(line()).toMatch(/^Nothing new for 3 min/);
      change({ pages: pagesOf([...working, calls('4', 'b', 'bash__run', { command: 'sleep 999' })]) });
      expect(line()).toMatch(/^Waits until the action is done/);
      change({ run: inTeam() });
      expect(line()).toMatch(/^The team/);
    });

    it('counts the helpers, and a press shows them', () => {
      const helper = (id: string, state: 'working' | 'done' | 'failed') => ({ id, toolName: 'subflow', startedAt: Date.now(), state, helperChat: id });
      const onShowHelpers = jest.fn();
      const steps = [helper('a', 'working'), helper('b', 'working'), helper('c', 'done'), helper('d', 'failed')];
      const { change } = show({ pages: pagesOf(working), run: inTeam({ steps, heardAt: Date.now() - 3 * minute }), onShowHelpers });
      fireEvent.click(screen.getByRole('button', { name: '2 helpers work, 1 done, 1 failed' }));
      expect(onShowHelpers).toHaveBeenCalled();
      change({ run: inTeam({ steps: [helper('a', 'working')] }) });
      expect(screen.getByRole('button', { name: '1 helper works' })).toBeTruthy();
    });
  });

  it('shows only the answer, or the work at once, to whoever wants that', () => {
    const { onUnfold, change } = show({ shownWork: 'answer' });
    expect(screen.getByText('All is well')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /1 action/ })).toBeNull();
    change({ unfolded: new Set(['1']) });
    expect(screen.getByText('Ran npm test')).toBeTruthy();

    change({ shownWork: 'everything' });
    expect(screen.getByText('Ran npm test')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /1 action/, expanded: true }));
    expect(onUnfold).toHaveBeenLastCalledWith('closed:1', true);
    change({ shownWork: 'everything', unfolded: new Set(['closed:1']) });
    expect(screen.queryByText('Ran npm test')).toBeNull();
  });

  it('says in plain words what FLUJO told the AI, not the words written for the AI', () => {
    const note = asks('4', 'SYSTEM NOTICE', { flujoNotice: 'turn_limit', injected: true });
    show({ pages: pagesOf([...worked.slice(0, 3), note, answers('5')]), shownWork: 'everything' });
    expect(screen.getByText('The AI used all the rounds this step allows. FLUJO asked it to sum up.')).toBeTruthy();
    expect(screen.queryByText(/SYSTEM NOTICE/)).toBeNull();
  });

  it.each([
    ['cutOff', 'The answer was cut off because it hit the length limit. Ask it to continue.', 'It goes'],
    ['noAnswer', 'The AI finished without writing an answer. Ask again.', ''],
  ])('says under an answer what is wrong with it: %s', (fact, remark, words) => {
    show({ pages: pagesOf([asks('1'), answers('2', words, { [fact]: true })]) });
    expect(screen.getByText(remark)).toBeTruthy();
  });

  it('says when the AI is asked again, with the day when that is not today', () => {
    const retryAt = Date.now() + 3 * 24 * 60 * 60_000;
    show({ pages: pagesOf([asks('1')]), run: { id: 'r', startedAt: 1000, steps: [], retryAt } });
    const day = new Date(retryAt).toLocaleDateString('en', { weekday: 'short' });
    expect(screen.getByText(text => text.startsWith('The AI does not answer. Next try: ') && text.includes(day))).toBeTruthy();
  });

  it.each<[NonNullable<ChatRun['waitsFor']>, string]>([
    ['app', 'Mail is being updated. The chat goes on by itself when that is done.'],
    ['memory', 'FLUJO has too little free memory right now. This chat goes on by itself as soon as there is room, or when you stop another one.'],
  ])('says what holds the work (%s)', (waitsFor, says) => {
    show({ pages: pagesOf([asks('1')]), run: { id: 'r', startedAt: 1000, steps: [], waitsFor, app: 'Mail' } });
    expect(screen.getAllByText(says)).not.toHaveLength(0);
  });

  it('says in one line what goes on now to whoever wants only the answer', () => {
    const pages = pagesOf([
      asks('1', 'Look at it'), calls('2', 'a', 'bash__run', { command: 'npm test' }), results('3', 'a'),
      calls('4', 'b', 'bash__run', { command: 'npm run lint' }),
    ]);
    const { change } = show({ pages, run: { id: 'run', startedAt: 1, steps: [] }, shownWork: 'answer' });
    expect(screen.getByText(/npm run lint/)).toBeTruthy();
    expect(screen.queryByText(/npm test/)).toBeNull();
    change({ shownWork: 'normal' });
    expect(screen.getByText(/npm test/)).toBeTruthy();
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
    expect(screen.getByRole('button', { name: /2 actions/ }).getAttribute('aria-expanded')).toBe('false');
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

  it('goes to a step inside many of the same kind', () => {
    const talk = createRef<TalkHandle>();
    const steps = Array.from({ length: 6 }, (_, at) => [
      calls(`${at * 2 + 2}`, `c${at}`, 'read_file', { path: `${at}.ts` }), results(`${at * 2 + 3}`, `c${at}`),
    ]).flat();
    const { onUnfold, change } = show({ ref: talk, pages: pagesOf([asks('1'), ...steps, answers('20')]) });
    let unfolded: ReadonlySet<string> = new Set();
    onUnfold.mockImplementation(id => {
      unfolded = new Set([...unfolded, id]);
      change({ unfolded });
    });
    act(() => talk.current!.goTo('6'));
    expect(screen.getByText('Read 2.ts')).toBeTruthy();
  });

  it('goes to a step that is folded while the agent works, and opens only what is needed, once', () => {
    const talk = createRef<TalkHandle>();
    const steps = Array.from({ length: 6 }, (_, at) => [
      calls(`${at * 2 + 2}`, `c${at}`, at % 2 ? 'read_file' : 'edit_file'), results(`${at * 2 + 3}`, `c${at}`),
    ]).flat();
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
    const step = screen.getByText('Running npm test').closest('li')!;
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
    change({ own: [own('failed', { key: 'chat.page.messageRefused', detail: 'The disk is full.' } as OwnMessage['problem'])] });
    expect(message.isConnected).toBe(true);
    expect(within(message).getByText('The disk is full.')).toBeTruthy();
    expect(within(message).getByText('Details').closest('details')!.open).toBe(false);
    fireEvent.click(within(message).getByRole('button', { name: 'Try again' }));
    fireEvent.click(within(message).getByRole('button', { name: 'Edit' }));
    expect(onAction.mock.calls).toEqual([['try-again', 'mine'], ['edit', 'mine']]);
    change({ own: [own('delivered')] });
    expect(within(message).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('says below a sent message which automation it waits for, and leaves the answer above it alone', () => {
    const run = { id: 'held-1', startedAt: 9000, steps: [], waitsFor: 'automation' as const, automation: 'Nightly backup' };
    const { change } = show({ own: [own('waiting')], run });
    const turn = screen.getByText('And now?').closest<HTMLElement>('[data-turn]')!;
    expect(within(turn).getByText(/Waits until the automation “Nightly backup”/)).toBeTruthy();
    expect(within(turn).queryByText('Sending')).toBeNull();
    expect(within(turn).getByRole('button', { name: 'Take back' })).toBeTruthy();
    expect(screen.getAllByText(/Nightly backup/)).toHaveLength(1);
    expect(screen.getByRole('button', { name: /1 action · 1 file changed/ })).toBeTruthy();
    change({ own: [own('waiting')], run: undefined });
    expect(within(turn).getByText('Sending')).toBeTruthy();
  });

  it('says when an agent with memory is busy elsewhere, for a waiting message and an answered question, and announces it', () => {
    const says = '“Jim” is busy with something else right now. It answers here after that.';
    const busy: ChatRun = { id: 'held-1', startedAt: 9000, steps: [], waitsFor: 'busy', agent: 'Jim' };
    const { change } = show({ own: [own('waiting')] });
    change({ own: [own('waiting')], run: busy });
    const turn = screen.getByText('And now?').closest<HTMLElement>('[data-turn]')!;
    expect(within(turn).getByText(says)).toBeTruthy();
    expect(within(turn).queryByText('Sending')).toBeNull();
    expect(within(turn).getByRole('button', { name: 'Take back' })).toBeTruthy();
    expect(screen.getAllByRole('status')[0].textContent).toBe(says);
    change({ own: [], pages: pagesOf([asks('1'), calls('2', 'q', 'question'), results('3', 'q', '"Go on?" = "Yes"')]), run: busy });
    expect(screen.getAllByText(says)).toHaveLength(2);
    expect(screen.queryByText('still working')).toBeNull();
    change({ own: [], pages: pagesOf([asks('1'), calls('2', 'q', 'question'), results('3', 'q', '"Go on?" = "Yes"')]), run: { id: 'run-2', startedAt: 9500, steps: [] } });
    expect(screen.queryByText(says)).toBeNull();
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
