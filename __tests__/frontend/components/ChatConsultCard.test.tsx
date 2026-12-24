/** @jest-environment jsdom */
/** A second opinion in its chat: one line that says who is asked or has answered, and the answers when the person opens it. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatConsultCard from '@/frontend/components/Chat/ChatConsultCard';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import type { MeetingEvent, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/frontend/components/Chat/ChatMarkdown', () => ({
  ChatMarkdownContent: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
const mockMeetings = {
  listForConversation: jest.fn(), get: jest.fn(), resume: jest.fn(), cancel: jest.fn(),
  promoteToMeeting: jest.fn(), commissionTeam: jest.fn(), listTeams: jest.fn(), putAway: jest.fn(),
};
jest.mock('@/frontend/services/meetings', () => ({
  meetingsService: new Proxy({}, { get: (_target, name: string) => (...args: unknown[]) => mockMeetings[name as keyof typeof mockMeetings](...args) }),
}));

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const guest = (id: string, name: string, over: Partial<MeetingParticipant> = {}) => ({ id, name, modelId: id, status: 'idle', ...over }) as unknown as MeetingParticipant;
const guests = [guest('g1', 'Careful'), guest('g2', 'Fast', { fleet: { machineId: MACHINE, machineName: 'Fly.io 1', target: 'model-fast', targetKind: 'model' } })];
let saves = 0;
const meeting = (over: Partial<MeetingRecord> = {}) => ({
  id: 'consult-1', title: 'Second opinion', mode: 'consult', status: 'completed', roundNumber: 1, participants: guests, policy: {}, motions: [], createdAt: Date.UTC(2026, 11, 22, 12), updatedAt: (saves += 1), ...over,
}) as unknown as MeetingRecord;
let seq = 0;
const event = (body: Record<string, unknown>) => ({ eventId: `e${(seq += 1)}`, seq, timestamp: seq, meetingId: 'consult-1', ...body }) as unknown as MeetingEvent;
const round = (number: number) => event({ type: 'round:started', round: { id: `r${number}`, number } });
const spoke = (participantId: string, content: string, fleetRun?: unknown) => event({ type: 'participant:spoke', participantId, content, ...(fleetRun ? { fleetRun } : {}) });
const failed = (participantId: string, error: string, fleetRun?: unknown) => event({ type: 'participant:error', participantId, error, ...(fleetRun ? { fleetRun } : {}) });

/** The list says of each one that it was saved since the last look. */
const list = (...records: MeetingRecord[]) => mockMeetings.listForConversation.mockImplementation(async () => (
  records.map((record) => ({ ...record, updatedAt: (saves += 1) }))
));
function serve(record: MeetingRecord, events: MeetingEvent[]) {
  list(record);
  mockMeetings.get.mockResolvedValue({ meeting: record, events });
}
const show = () => render(<ChatConsultCard conversationId="chat-1" refreshKey="1" />);
const line = () => screen.findByRole('region', { name: /^Second opinion/ });
const press = (name: string, where: HTMLElement = document.body) => fireEvent.click(within(where).getByRole('button', { name }));
const chooseMore = (item: string, where?: HTMLElement) => {
  press('More', where);
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
};

beforeEach(() => {
  for (const mock of Object.values(mockMeetings)) mock.mockReset().mockResolvedValue({});
  mockMeetings.listTeams.mockResolvedValue([]);
});

it('is one closed line that says who answered, and shows the answers on demand', async () => {
  serve(meeting(), [round(1), spoke('g1', 'Looks right.'), spoke('g2', 'Agreed.')]);
  show();
  await line();
  expect(screen.getByRole('status')).toHaveTextContent('Answer from Careful and Fast');
  expect(screen.getByRole('button', { name: 'Show' })).toHaveAttribute('aria-expanded', 'false');
  press('Show');
  expect(screen.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-expanded', 'true');
  expect(within(screen.getByRole('group', { name: 'Careful' })).getByText('Looks right.')).toBeInTheDocument();
});

it('shows the guest that failed with its reason next to the answer that arrived', async () => {
  serve(meeting(), [round(1), spoke('g1', 'Looks right.'), failed('g2', 'Fly.io 1 did not answer.')]);
  show();
  await line();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2 answered');
  press('Show');
  expect(within(screen.getByRole('group', { name: 'Fast' })).getByText(/Fly\.io 1 did not answer\./)).toBeInTheDocument();
});

it('says in the reader\'s language what FLUJO saved in English', async () => {
  localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
  serve(meeting({ status: 'paused', participants: [guests[0]], error: 'Saved.', errorCode: 'waiting-for-guests' }), [
    round(1), event({ type: 'participant:error', participantId: 'g1', error: 'Saved.', errorCode: 'answer-cut-off' }),
  ]);
  render(<I18nProvider><ChatConsultCard conversationId="chat-1" refreshKey="1" /></I18nProvider>);
  await screen.findByRole('region', { name: /^Zweitmeinung/ });
  press('Anzeigen');
  expect(screen.getByText('Wartet, bis alle Eingeladenen frei sind.')).toBeInTheDocument();
  expect(screen.getByText(/bevor diese Antwort kam/)).toBeInTheDocument();
  expect(screen.queryByText(/Saved\./)).not.toBeInTheDocument();
  localStorage.clear();
});

it('says when nobody answered', async () => {
  serve(meeting({ participants: [guests[0]] }), [round(1), failed('g1', 'Out of credit.')]);
  show();
  await line();
  expect(screen.getByRole('status')).toHaveTextContent('No answer from Careful');
});

it('opens the chat of an answer on the machine that gave it, also when that run failed', async () => {
  serve(meeting(), [round(1), spoke('g1', 'Here.', { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'there-1' }),
    failed('g2', 'Out of credit.', { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'there-2' })]);
  show();
  await line();
  press('Show');
  expect(screen.getAllByRole('button', { name: 'Open on Fly.io 1' })).toHaveLength(2);
});

it('shows only the newest round, so an old answer is not taken for a new one', async () => {
  serve(meeting({ roundNumber: 2 }), [round(1), spoke('g1', 'Old answer.'), round(2), spoke('g2', 'New answer.')]);
  show();
  await line();
  press('Show');
  expect(screen.queryByText('Old answer.')).not.toBeInTheDocument();
  expect(screen.getByText('New answer.')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Careful' })).getByText('Gave no answer')).toBeInTheDocument();
});

it('says who is asked, who cannot be reached and how many answered, and stops the round', async () => {
  serve(meeting({ status: 'running', participants: [guests[0], { ...guests[1], status: 'running', unreachable: true }] }), [round(1), spoke('g1', 'Done.')]);
  show();
  await line();
  expect(screen.getByRole('status')).toHaveTextContent('Asking Careful and Fast · 1 of 2 answered · Fast cannot be reached right now, FLUJO keeps trying');
  expect(screen.queryByRole('button', { name: 'Ask again' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Put away' })).not.toBeInTheDocument();

  serve(meeting({ status: 'cancelled' }), [round(1), spoke('g1', 'Done.')]);
  press('Stop');
  expect(await screen.findByText('Stopped before an answer')).toBeInTheDocument();
  expect(mockMeetings.cancel).toHaveBeenCalledWith('consult-1');
  expect(screen.getByText('Done.')).toBeInTheDocument();
});

it.each(['paused', 'draft'] as const)('is not taken for finished while it is %s, and goes on when the person says so', async (status) => {
  serve(meeting({ status }), []);
  show();
  await line();
  expect(screen.getByRole('status')).toHaveTextContent('Waiting to ask Careful and Fast');
  serve(meeting({ status: 'running' }), [round(1)]);
  press('Go on');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Asking Careful and Fast'));
  expect(mockMeetings.resume).toHaveBeenCalledWith('consult-1');
});

it('asks again with a question of any length, and keeps the text when that fails', async () => {
  serve(meeting(), [round(1), spoke('g1', 'One.'), spoke('g2', 'Two.')]);
  mockMeetings.resume.mockRejectedValueOnce(new Error('The meeting is busy.'));
  show();
  const long = `And the cost? ${'x'.repeat(50_000)}`;
  const region = await line();
  press('Ask again');
  const field = within(region).getByRole('textbox');
  expect(field).not.toHaveAttribute('maxlength');
  fireEvent.change(field, { target: { value: long } });
  press('Ask');
  expect(await screen.findByText(/The meeting is busy\./)).toBeInTheDocument();
  expect(field).toHaveValue(long);
  await waitFor(() => expect(field).toBeEnabled());
  press('Ask');
  await waitFor(() => expect(within(region).queryByRole('textbox')).not.toBeInTheDocument());
  expect(mockMeetings.resume).toHaveBeenLastCalledWith('consult-1', long);
});

it('can be put away, and that is saved with it', async () => {
  serve(meeting(), [round(1), spoke('g1', 'One.')]);
  const view = show();
  await line();
  mockMeetings.listForConversation.mockResolvedValue([meeting({ origin: { conversationId: 'chat-1', putAway: true } } as never)]);
  press('Put away');
  await waitFor(() => expect(view.container).toBeEmptyDOMElement());
  expect(mockMeetings.putAway).toHaveBeenCalledWith('consult-1');
});

it('starts an AI team only after its goal was confirmed', async () => {
  serve(meeting(), [round(1), spoke('g1', 'One.')]);
  mockMeetings.commissionTeam.mockResolvedValue({ teamId: 'team-1', meeting: meeting({ teamIds: ['team-1'] }) });
  show();
  await line();
  chooseMore('Start an AI team');
  const dialog = await screen.findByRole('dialog');
  expect(mockMeetings.commissionTeam).not.toHaveBeenCalled();
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Build it' } });
  press('Start an AI team', dialog);
  await waitFor(() => expect(mockMeetings.commissionTeam).toHaveBeenCalledWith('consult-1', expect.objectContaining({ goal: 'Build it' })));
});

it('shows nothing for a chat without a second opinion, and says when they cannot be read', async () => {
  mockMeetings.listForConversation.mockResolvedValue([]);
  const view = show();
  await waitFor(() => expect(mockMeetings.listForConversation).toHaveBeenCalled());
  expect(view.container).toBeEmptyDOMElement();
  mockMeetings.listForConversation.mockRejectedValue(new Error('HTTP 500'));
  view.rerender(<ChatConsultCard conversationId="chat-1" refreshKey="2" />);
  expect(await screen.findByText(/HTTP 500/)).toBeInTheDocument();
});

describe('reads that take their time', () => {
  const POLL_MS = 2_500;
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const pending = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };
  const running = meeting({ status: 'running' });
  const done = [round(1), spoke('g1', 'One.'), spoke('g2', 'Two.')];
  const chat = (conversationId: string, refreshKey = '1') => <ChatConsultCard conversationId={conversationId} refreshKey={refreshKey} />;

  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  it('shows the end of a round although every read takes longer than the time between two', async () => {
    serve(running, [round(1)]);
    render(chat('chat-1'));
    await wait(0);
    expect(screen.getByRole('status')).toHaveTextContent('Asking Careful and Fast');
    const reads: Array<ReturnType<typeof pending<unknown>>> = [];
    mockMeetings.get.mockImplementation(() => {
      reads.push(pending<unknown>());
      return reads[reads.length - 1].promise;
    });
    await wait(3 * POLL_MS);
    reads[0].resolve({ meeting: meeting(), events: done });
    await wait(0);
    expect(screen.getByRole('status')).toHaveTextContent('Answer from Careful and Fast');
    expect(screen.getByText('Two.')).toBeInTheDocument();
    expect(reads).toHaveLength(1);
  });

  it('reads at once when the chat moved on, also while a read is under way, and never goes back to older news', async () => {
    const slow = pending<unknown>();
    mockMeetings.listForConversation.mockResolvedValue([running]);
    mockMeetings.get.mockReturnValueOnce(slow.promise).mockResolvedValue({ meeting: meeting(), events: done });
    const view = render(chat('chat-1'));
    await wait(0);
    view.rerender(chat('chat-1', '2'));
    await wait(0);
    expect(screen.getByRole('status')).toHaveTextContent('Answer from Careful and Fast');
    slow.resolve({ meeting: running, events: [round(1)] });
    await wait(0);
    expect(screen.getByRole('status')).toHaveTextContent('Answer from Careful and Fast');
  });

  it('reads one again only when it was saved since', async () => {
    mockMeetings.listForConversation.mockResolvedValue([running]);
    mockMeetings.get.mockResolvedValue({ meeting: running, events: [round(1)] });
    render(chat('chat-1'));
    await wait(3 * POLL_MS);
    expect(mockMeetings.get).toHaveBeenCalledTimes(1);
    serve(meeting(), done);
    await wait(POLL_MS);
    expect(screen.getByRole('status')).toHaveTextContent('Answer from Careful and Fast');
  });

  it('is not held up for good by a read that never ends', async () => {
    serve(running, [round(1)]);
    render(chat('chat-1'));
    await wait(0);
    mockMeetings.get.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValue({ meeting: meeting(), events: done });
    await wait(2 * 60_000);
    expect(screen.getByRole('status')).toHaveTextContent('Answer from Careful and Fast');
  });

  it('says in plain words that FLUJO is away and that the line goes on by itself', async () => {
    mockMeetings.listForConversation.mockResolvedValue([running]);
    mockMeetings.get.mockResolvedValue({ meeting: running, events: [round(1)] });
    render(chat('chat-1'));
    await wait(0);
    mockMeetings.listForConversation.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await wait(POLL_MS);
    expect(screen.getByRole('alert')).toHaveTextContent('FLUJO does not answer right now. This goes on by itself as soon as it does.');
    expect(screen.getByRole('status')).toHaveTextContent('Asking');
    await wait(POLL_MS);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the news of the others when one cannot be read, and keeps what it knew of that one', async () => {
    const asked = (id: string, ask: string) => meeting({ id, origin: { conversationId: 'chat-1', ask }, status: 'running' });
    const first = asked('consult-1', 'First question?');
    const second = asked('consult-2', 'Second question?');
    const before = async (id: string) => (id === first.id
      ? { meeting: first, events: [round(1), spoke('g1', 'Kept.')] }
      : { meeting: second, events: [round(1)] });
    list(first, second);
    mockMeetings.get.mockImplementation(before);
    render(chat('chat-1'));
    await wait(0);
    mockMeetings.get.mockImplementation(async (id: string) => {
      if (id === first.id) throw new Error('HTTP 500');
      return { meeting: { ...second, status: 'completed' }, events: [round(1), spoke('g1', 'New.')] };
    });
    await wait(POLL_MS);
    expect(screen.getByText('New.')).toBeInTheDocument();
    expect(screen.getByText('Kept.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Not every second opinion could be read: HTTP 500');
    mockMeetings.get.mockImplementation(before);
    await wait(POLL_MS);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['putting it away', () => press('Put away'), 'putAway'],
    ['opening it as a meeting', () => chooseMore('Open as meeting'), 'promoteToMeeting'],
    ['Stop', () => press('Stop'), 'cancel'],
  ] as const)('leaves the chat the person switched to alone when %s in the last chat ends late', async (_what, act_, call) => {
    const action = pending<unknown>();
    const other = pending<MeetingRecord[]>();
    serve(call === 'cancel' ? running : meeting(), done);
    mockMeetings[call].mockReturnValue(action.promise);
    mockPush.mockClear();
    const view = render(chat('chat-1'));
    await wait(0);
    act_();
    mockMeetings.listForConversation.mockReset().mockReturnValueOnce(other.promise).mockResolvedValue([]);
    view.rerender(chat('chat-2'));
    await wait(0);
    action.resolve({});
    await wait(0);
    mockMeetings.get.mockResolvedValue({ meeting: meeting({ id: 'consult-2' }), events: [round(1), spoke('g1', 'From the other chat.')] });
    other.resolve([meeting({ id: 'consult-2' })]);
    await wait(0);
    expect(screen.getByText('From the other chat.')).toBeInTheDocument();
    expect(mockMeetings.listForConversation.mock.calls).toEqual([['chat-2']]);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('leaves the chat the person switched to alone when a team of the last chat starts late', async () => {
    const action = pending<unknown>();
    serve(meeting(), done);
    mockMeetings.commissionTeam.mockReturnValue(action.promise);
    const view = render(chat('chat-1'));
    await wait(0);
    chooseMore('Start an AI team');
    press('Start an AI team', screen.getByRole('dialog'));
    mockMeetings.listForConversation.mockReset().mockResolvedValue([]);
    view.rerender(chat('chat-2'));
    await wait(0);
    action.resolve({});
    await wait(0);
    expect(mockMeetings.commissionTeam).toHaveBeenCalledTimes(1);
    expect(mockMeetings.listForConversation.mock.calls).toEqual([['chat-2']]);
  });

  it('sends Stop once: the button waits for the read after it', async () => {
    serve(running, [round(1)]);
    render(chat('chat-1'));
    await wait(0);
    const read = pending<unknown>();
    mockMeetings.get.mockReturnValue(read.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await wait(0);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeDisabled();
    read.resolve({ meeting: meeting({ status: 'cancelled' }), events: [round(1)] });
    await wait(0);
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(mockMeetings.cancel).toHaveBeenCalledTimes(1);
  });
});

describe('several second opinions in one chat', () => {
  const at = (id: string, hour: number, over: Partial<MeetingRecord> = {}) => meeting({
    id, createdAt: Date.UTC(2026, 11, 22, hour), origin: { conversationId: 'chat-1', ask: `Question ${id}?` }, ...over,
  });
  const serveAll = (items: MeetingRecord[]) => {
    mockMeetings.listForConversation.mockResolvedValue(items);
    mockMeetings.get.mockImplementation(async (id: string) => ({ meeting: items.find((item) => item.id === id), events: [round(1), spoke('g1', `Answer to ${id}.`)] }));
  };
  const shown = () => screen.queryAllByRole('region', { name: /^Second opinion/ }).map((item) => item.dataset.consultMeeting);
  const chat = (refreshKey: string) => <ChatConsultCard conversationId="chat-1" refreshKey={refreshKey} />;

  it('show the newest one, those that are not over and those with a team, newest first', async () => {
    serveAll([at('c3', 3), at('c1', 1, { status: 'running' }), at('c5', 5), at('c2', 2, { teamIds: ['team-1'] }), at('c4', 4, { status: 'draft' })]);
    show();
    await screen.findAllByRole('region', { name: /^Second opinion/ });
    expect(shown()).toEqual(['c5', 'c4', 'c2', 'c1']);
  });

  it('do not bring back an older one when the newest was put away', async () => {
    serveAll([at('c2', 2, { origin: { conversationId: 'chat-1', putAway: true } } as never), at('c1', 1)]);
    const view = show();
    await waitFor(() => expect(mockMeetings.listForConversation).toHaveBeenCalled());
    expect(view.container).toBeEmptyDOMElement();
  });

  it('keep one with a question that was not sent yet', async () => {
    serveAll([at('c1', 1)]);
    const view = render(chat('1'));
    await line();
    press('Ask again');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Half a thought' } });
    serveAll([at('c2', 2), at('c1', 1)]);
    view.rerender(chat('2'));
    await waitFor(() => expect(shown()).toEqual(['c2', 'c1']));
    expect(screen.getByRole('textbox')).toHaveValue('Half a thought');
  });

  it('keep one whose question was typed while a read that leaves it out was under way', async () => {
    serveAll([at('c1', 1)]);
    const view = render(chat('1'));
    await line();
    press('Ask again');
    let answer!: () => void;
    const gate = new Promise<void>((resolve) => { answer = resolve; });
    mockMeetings.listForConversation.mockResolvedValue([at('c2', 2), at('c1', 1)]);
    mockMeetings.get.mockImplementation(async () => {
      await gate;
      return { meeting: at('c2', 2), events: [round(1)] };
    });
    view.rerender(chat('2'));
    await waitFor(() => expect(mockMeetings.get).toHaveBeenCalledWith('c2'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Half a thought' } });
    await act(async () => answer());
    expect(shown()).toEqual(['c2', 'c1']);
    expect(screen.getByRole('textbox')).toHaveValue('Half a thought');
  });

  it('show the team started from one and bring it into view once', async () => {
    const working = { teamId: 'team-1', goal: 'Build it', status: 'working', members: [], messages: [], tasks: [] };
    const scroll = jest.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
    try {
      serveAll([at('c1', 1)]);
      const view = render(chat('1'));
      await line();
      mockMeetings.listTeams.mockResolvedValue([working]);
      mockMeetings.commissionTeam.mockImplementation(async () => {
        serveAll([at('c1', 1, { teamIds: ['team-1'] })]);
        return { teamId: 'team-1' };
      });
      chooseMore('Start an AI team');
      press('Start an AI team', await screen.findByRole('dialog'));
      await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: 'nearest' }));
      expect(await screen.findByRole('button', { name: 'Pause team' })).toBeEnabled();
      serveAll([at('c1', 1, { teamIds: ['team-1'], lastEventSeq: 9 } as never)]);
      view.rerender(chat('2'));
      await waitFor(() => expect(mockMeetings.listForConversation).toHaveBeenCalledTimes(3));
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); }
  });
});
