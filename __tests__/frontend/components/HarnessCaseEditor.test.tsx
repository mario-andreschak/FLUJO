import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ImproveAgents from '@/frontend/components/HarnessLab';
import CaseEditor from '@/frontend/components/HarnessLab/CaseEditor';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { HarnessCase, HarnessRunView } from '@/shared/types/harness';

const example: HarnessCase = { id: 'example-1', split: 'train', input: 'Summarize this note', required: [], forbidden: [] };
const target = { kind: 'flow', flowId: 'shop', nodeId: 'answer' } as const;
const option = { id: 'step', label: 'Shop / Answer', target, prompt: 'Answer.', modelId: 'ai', tools: ['srv::fetch_hours'] };
const view = (extra: Partial<HarnessRunView> = {}): HarnessRunView => ({ id: 'test', createdAt: 5, updatedAt: 6, status: 'completed', used: false,
  model: { id: 'ai', name: 'AI', adapter: 'openai' }, totalTokens: 1, modelTimeMs: 1, modelCallsStarted: 9, selectedId: 'general:1',
  input: { name: 'Shop / Answer', target, rounds: 1, basePrompt: 'Answer.', realTools: [], realReads: true },
  candidates: [{ id: 'baseline', round: 0, scope: 'baseline', prompt: 'Answer.', rationale: '', quality: 0, compliance: 1, tried: 1 },
    { id: 'general:1', round: 1, scope: 'general', prompt: 'Say please.', rationale: '', quality: 1, compliance: 1, tried: 1 }],
  examples: [{ id: 'a', split: 'train', input: 'When do you open?', before: 0, after: 1 }],
  decision: { eligible: true, reasons: ['better'], checked: 0 }, ...extra });
const row = (id: string, createdAt: number) => ({ id, name: id, status: 'completed', createdAt, eligible: false, used: false });

let answers: Record<string, unknown>;
let requests: Array<{ path: string; body?: Record<string, unknown> }>;
beforeEach(() => {
  requests = [];
  window.localStorage.clear();
  answers = {
    '/api/accounts/session': { mode: 'off', user: null },
    '/api/harness': { models: [{ id: 'ai', name: 'AI', label: 'AI' }], runs: [row('new test', 9)], next: 'older' },
    '/api/harness?cursor=older': { runs: [row('old test', 3)], next: null },
    '/api/harness/profiles': { targets: [option], profiles: [] },
    '/api/harness/examples?flowId=shop': { next: null, examples: [1, 2, 2, 3, 4, 5].map(number => (
      { from: { conversationId: 'chat', messageId: `m${number}` }, chat: 'Chat', at: number, input: `Question ${number}`, tools: [] })) },
  };
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const path = url.replace(/[?&]workspace=[^&]*/, '');
    requests.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const answer = init?.method ? answers[`${init.method} ${path}`] : answers[path];
    const failed = answer instanceof Error;
    return { ok: !failed && answer !== undefined, status: failed ? 409 : 200, json: async () => failed ? { error: answer.message, code: answer.name } : answer };
  }) as unknown as typeof fetch;
  window.history.replaceState(null, '', '/harness?flowId=shop');
});
const open = async () => {
  render(<I18nProvider><ImproveAgents /></I18nProvider>);
  await screen.findByRole('button', { name: 'Start the test' });
};
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

describe('Improve agents', () => {
  it('says what each example is used for', () => {
    render(<I18nProvider><CaseEditor cases={[example]} disabled={false} onChange={() => undefined} /></I18nProvider>);
    expect(screen.getByRole('combobox', { name: 'Used for' })).toHaveTextContent('Learning');
  });

  it('makes different examples from the last chats, keeps every second one back and starts the test once', async () => {
    await open();
    await click('Make examples from my last chats');
    expect(screen.getAllByRole('combobox', { name: 'Used for' }).map(item => item.textContent)).toEqual(['Learning', 'Final check', 'Learning']);
    expect(screen.getByText(/^Examples kept back to check the better version at the end: 1\./)).toBeInTheDocument();
    answers['POST /api/harness'] = view();
    await click('Start the test');
    const { id, input } = requests.find(request => request.path === '/api/harness' && request.body)!.body as { id: string; input: { cases: HarnessCase[] } };
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(input.cases.map(item => [item.input, item.from?.messageId])).toEqual([['Question 1', 'm1'], ['Question 2', 'm2'], ['Question 3', 'm3']]);
    expect(screen.getByText(/It was not checked on new examples/)).toBeInTheDocument();
  });

  it('says what is missing instead of starting, and starts with a single example', async () => {
    await open();
    await click('Start the test');
    expect(screen.getByText('Add at least one example.')).toBeInTheDocument();
    await click('Add an example');
    expect(screen.getByText('Write in every example what is asked, or remove the empty ones.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), { target: { value: 'When do you open?' } });
    answers['POST /api/harness'] = view({ status: 'pending', decision: undefined, waiting: { reason: 'plan', until: Date.now() + 60_000, tries: 1 } });
    await click('Start the test');
    expect(screen.getByText(/^The plan of .+ is used up for now\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
  });

  describe('a test that is not started yet', () => {
    const asked = () => screen.queryAllByRole('textbox', { name: 'What is asked' }).map(box => (box as HTMLTextAreaElement).value);
    const write = async (text: string) => {
      await click('Add an example');
      fireEvent.change(screen.getAllByRole('textbox', { name: 'What is asked' }).at(-1)!, { target: { value: text } });
    };
    const openAgain = async () => { cleanup(); await open(); };

    it('is still there after another tab of the page or a reload, with the instructions the step has now', async () => {
      await open();
      await write('When do you open?');
      answers['/api/harness/profiles'] = { targets: [{ ...option, prompt: 'Answer briefly.' }], profiles: [] };
      await openAgain();
      expect(asked()).toEqual(['When do you open?']);
      answers['POST /api/harness'] = view();
      await click('Start the test');
      expect(requests.find(request => request.path === '/api/harness' && request.body)!.body).toMatchObject({ input: { basePrompt: 'Answer briefly.' } });
      await openAgain();
      expect(asked()).toEqual([]);
    });

    it('belongs to its step only', async () => {
      answers['/api/harness/profiles'] = { targets: [option, { ...option, id: 'other', target: { ...target, flowId: 'other' } }], profiles: [] };
      await open();
      await write('When do you open?');
      window.history.replaceState(null, '', '/harness?flowId=other');
      await openAgain();
      expect(asked()).toEqual([]);
    });

    it('goes when the person starts over, and comes back with one click', async () => {
      await open();
      expect(screen.queryByRole('button', { name: 'Start over' })).not.toBeInTheDocument();
      await write('When do you open?');
      await click('Start over');
      expect(asked()).toEqual([]);
      await click('Bring back what stood here before');
      expect(asked()).toEqual(['When do you open?']);
      await openAgain();
      expect(asked()).toEqual(['When do you open?']);
    });

    it.each(['{"cases":', '"text"', '{"name":"Hours"}'])('does not keep the page from opening when what is saved is damaged: %s', async (damaged) => {
      await open();
      await write('When do you open?');
      window.localStorage.setItem(Object.keys(window.localStorage)[0], damaged);
      await openAgain();
      expect(asked()).toEqual([]);
      await write('Are you open on Sunday?');
      expect(asked()).toEqual(['Are you open on Sunday?']);
    });

    it('follows what another window writes', async () => {
      await open();
      await write('When do you open?');
      const [key] = Object.keys(window.localStorage);
      const saved = JSON.parse(window.localStorage.getItem(key)!);
      window.localStorage.setItem(key, JSON.stringify({ ...saved, cases: [{ ...saved.cases[0], input: 'Are you open on Sunday?' }] }));
      act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
      expect(asked()).toEqual(['Are you open on Sunday?']);
    });
  });

  it('shows older tests on request', async () => {
    await open();
    await click('Show older ones');
    expect(within(screen.getByRole('list')).getAllByRole('listitem').map(item => item.textContent)).toEqual([expect.stringContaining('new test'), expect.stringContaining('old test')]);
    expect(screen.queryByRole('button', { name: 'Show older ones' })).not.toBeInTheDocument();
  });

  it('deletes a test from the list at once, and Undo brings it back', async () => {
    await open();
    answers['DELETE /api/harness/new%20test'] = answers['DELETE /api/harness/new test'] = { trashId: 'kept' };
    await click('Delete the test “new test”');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('There is no test yet.')).toBeInTheDocument();
    answers['POST /api/trash/kept/restore'] = {};
    await click(/^Undo/);
    await waitFor(() => expect(within(screen.getByRole('list')).getByText('new test')).toBeInTheDocument());
  });

  it('stores the settings for improving by itself when a field is left, and only then', async () => {
    await open();
    await click('Settings for improving by itself');
    const pause = screen.getByRole('textbox', { name: 'Minutes to wait between two tests' });
    const stored = () => requests.filter(request => request.path === '/api/harness/profiles' && request.body).map(request => request.body!.policy);
    fireEvent.change(pause, { target: { value: 'soon' } });
    fireEvent.blur(pause);
    expect(screen.getByText('A whole number is needed, 0 or more.')).toBeInTheDocument();
    expect(stored()).toEqual([]);
    answers['POST /api/harness/profiles'] = {};
    fireEvent.change(pause, { target: { value: '0' } });
    await act(async () => { fireEvent.blur(pause); });
    expect(stored()).toEqual([expect.objectContaining({ cooldownMinutes: 0, automatic: false })]);
  });

  it('keeps one example to learn from when the others are taken out', async () => {
    await open();
    await click('Make examples from my last chats');
    for (let left = 3; left > 1; left--) await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]); });
    expect(screen.getAllByRole('combobox', { name: 'Used for' }).map(item => item.textContent)).toEqual(['Learning']);
  });

  it('keeps the list up to date while a test is at work', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    try {
      answers['/api/harness'] = { models: [], runs: [{ ...row('new test', 9), status: 'pending' }], next: null };
      await open();
      answers['/api/harness'] = { models: [], runs: [row('new test', 9)], next: null };
      await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
      expect(within(screen.getByRole('list')).getByText('Done')).toBeInTheDocument();
      const asked = requests.length;
      await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
      expect(requests).toHaveLength(asked);
    } finally { jest.useRealTimers(); }
  });

  describe('an answer that was asked for earlier and comes later', () => {
    const later = (path: string) => {
      let answer!: (value: unknown) => Promise<void>;
      answers[path] = new Promise(resolve => { answer = value => act(async () => { resolve(value); }); });
      return answer;
    };
    beforeEach(() => { jest.useFakeTimers({ advanceTimers: true }); });
    afterEach(() => { jest.useRealTimers(); });

    it('does not hide that the agent has the better version', async () => {
      const first = { id: 'v1', createdAt: 1, label: 'Start', prompt: 'Answer.' };
      const better = { id: 'v2', createdAt: 7, activatedAt: 7, parentId: 'v1', experimentId: 'test', label: 'Shop / Answer', prompt: 'Say please.' };
      const profile = { id: 'step', target, updatedAt: 1, versions: [first], activeVersionId: 'v1', events: [], queue: { pendingTasks: 0 },
        policy: { automatic: false, minExamples: 4, cooldownHours: 24, dailyRuns: 1, maxModelCalls: 20 } };
      await open();
      await click('Add an example');
      fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), { target: { value: 'When do you open?' } });
      answers['POST /api/harness'] = view({ status: 'pending', decision: undefined });
      await click('Start the test');
      answers['/api/harness/test'] = view();
      const answerLate = later('/api/harness/profiles');
      await act(async () => { await jest.advanceTimersByTimeAsync(2_000); });
      answers['POST /api/harness/test'] = view({ used: true, updatedAt: 8 });
      answers['/api/harness/profiles'] = { targets: [option], profiles: [{ ...profile, versions: [first, better], activeVersionId: 'v2' }] };
      await click('Use the better version');
      expect(screen.getByText(/^The agent has the better version\./)).toBeInTheDocument();
      await answerLate({ targets: [option], profiles: [profile] });
      expect(screen.getByText(/^The agent has the better version\./)).toBeInTheDocument();
    });

    it('does not bring back a test that was deleted meanwhile', async () => {
      const list = { models: [], runs: [{ ...row('new test', 9), status: 'pending' }], next: null };
      answers['/api/harness'] = list;
      await open();
      const answerLate = later('/api/harness');
      await act(async () => { await jest.advanceTimersByTimeAsync(10_000); });
      answers['DELETE /api/harness/new%20test'] = answers['DELETE /api/harness/new test'] = { trashId: 'kept' };
      await click('Delete the test “new test”');
      expect(screen.getByText('There is no test yet.')).toBeInTheDocument();
      await answerLate(list);
      expect(screen.getByText('There is no test yet.')).toBeInTheDocument();
    });
  });

  it('explains a failure in plain words with the technical text under Details, and can go on', async () => {
    answers['/api/harness/new%20test'] = answers['/api/harness/new test'] = view({ status: 'failed', decision: undefined, errorCode: 'ai-sign-in', error: '401 invalid x-api-key' });
    await open();
    await click(/^new test/);
    expect(screen.getByText(/The AI did not accept the sign-in or key/)).toBeInTheDocument();
    expect(screen.queryByText('401 invalid x-api-key')).not.toBeInTheDocument();
    await click('Details');
    expect(screen.getByText('401 invalid x-api-key')).toBeInTheDocument();
    const failure = new Error('gone'); failure.name = 'agent-gone';
    answers['POST /api/harness/test'] = failure;
    await click('Go on');
    await waitFor(() => expect(screen.getByText(/This agent or its memory is no longer there/)).toBeInTheDocument());
  });
});
