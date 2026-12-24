/** @jest-environment jsdom */
/** The second-opinion card of a chat: every guest of the newest round, also the one that failed or was stopped. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import ChatConsultCard from '@/frontend/components/Chat/ChatConsultCard';
import type { MeetingEvent, MeetingParticipant, MeetingRecord } from '@/shared/types/meeting';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/frontend/components/Chat/ChatMarkdown', () => ({
  ChatMarkdownContent: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
}));
const mockMeetings = {
  listForConversation: jest.fn(), get: jest.fn(), resume: jest.fn(), cancel: jest.fn(),
  promoteToMeeting: jest.fn(), commissionTeam: jest.fn(), listTeams: jest.fn(),
};
jest.mock('@/frontend/services/meetings', () => ({
  meetingsService: new Proxy({}, { get: (_target, name: string) => (...args: unknown[]) => mockMeetings[name as keyof typeof mockMeetings](...args) }),
}));

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const guest = (id: string, name: string, over: Partial<MeetingParticipant> = {}) => ({ id, name, modelId: id, status: 'idle', ...over }) as unknown as MeetingParticipant;
const guests = [guest('g1', 'Careful'), guest('g2', 'Fast', { fleet: { machineId: MACHINE, machineName: 'Fly.io 1', target: 'model-fast', targetKind: 'model' } })];
const meeting = (over: Partial<MeetingRecord> = {}) => ({
  id: 'consult-1', title: 'Second opinion', mode: 'consult', status: 'completed', roundNumber: 1, participants: guests, policy: {}, motions: [], createdAt: Date.UTC(2026, 11, 22, 12), ...over,
}) as unknown as MeetingRecord;
let seq = 0;
const event = (body: Record<string, unknown>) => ({ eventId: `e${(seq += 1)}`, seq, timestamp: seq, meetingId: 'consult-1', ...body }) as unknown as MeetingEvent;
const round = (number: number) => event({ type: 'round:started', round: { id: `r${number}`, number } });
const spoke = (participantId: string, content: string, fleetRun?: unknown) => event({ type: 'participant:spoke', participantId, content, ...(fleetRun ? { fleetRun } : {}) });
const failed = (participantId: string, error: string, fleetRun?: unknown) => event({ type: 'participant:error', participantId, error, ...(fleetRun ? { fleetRun } : {}) });

function serve(record: MeetingRecord, events: MeetingEvent[]) {
  mockMeetings.listForConversation.mockResolvedValue([record]);
  mockMeetings.get.mockResolvedValue({ meeting: record, events });
}
const show = () => render(<ChatConsultCard conversationId="chat-1" refreshKey="1" />);
const card = () => screen.findByRole('region', { name: /^Second opinion/ });

beforeEach(() => {
  for (const mock of Object.values(mockMeetings)) mock.mockReset().mockResolvedValue({});
  mockMeetings.listTeams.mockResolvedValue([]);
});

it('shows the guest that failed with its reason next to the answer that arrived', async () => {
  serve(meeting(), [round(1), spoke('g1', 'Looks right.'), failed('g2', 'Fly.io 1 did not answer.')]);
  show();
  await card();
  expect(within(screen.getByRole('group', { name: 'Careful' })).getByText('Looks right.')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Fast' })).getByText(/Fly\.io 1 did not answer\./)).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('1 of 2 answered');
});

it('opens the chat of an answer on the machine that gave it, also when that run failed', async () => {
  serve(meeting(), [round(1), spoke('g1', 'Here.', { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'there-1' }),
    failed('g2', 'Out of credit.', { machineId: MACHINE, machineName: 'Fly.io 1', conversationId: 'there-2' })]);
  show();
  await card();
  expect(screen.getAllByRole('button', { name: 'Open on Fly.io 1' })).toHaveLength(2);
});

it('shows only the newest round, so an old answer is not taken for a new one', async () => {
  serve(meeting({ roundNumber: 2 }), [round(1), spoke('g1', 'Old answer.'), round(2), spoke('g2', 'New answer.')]);
  show();
  await card();
  expect(screen.queryByText('Old answer.')).not.toBeInTheDocument();
  expect(screen.getByText('New answer.')).toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: 'Careful' })).getByText('Gave no answer this round')).toBeInTheDocument();
});

it('says who is still working and stops the round', async () => {
  serve(meeting({ status: 'running', participants: [guests[0], { ...guests[1], status: 'running' }] }), [round(1), spoke('g1', 'Done.')]);
  show();
  await card();
  expect(screen.getByRole('status')).toHaveTextContent('Asking…');
  expect(screen.getByRole('group', { name: 'Fast' })).toHaveAttribute('data-guest-outcome', 'working');
  expect(screen.queryByRole('button', { name: 'Next round' })).not.toBeInTheDocument();

  serve(meeting({ status: 'cancelled' }), [round(1), spoke('g1', 'Done.')]);
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(await screen.findByText('Stopped before an answer')).toBeInTheDocument();
  expect(mockMeetings.cancel).toHaveBeenCalledWith('consult-1');
  expect(screen.getByText('Done.')).toBeInTheDocument();
});

it('asks one more round with Enter, and keeps the text when that fails', async () => {
  serve(meeting(), [round(1), spoke('g1', 'One.'), spoke('g2', 'Two.')]);
  mockMeetings.resume.mockRejectedValueOnce(new Error('The meeting is busy.'));
  show();
  const field = within(await card()).getByRole('textbox');
  expect(field).toHaveAttribute('maxlength', '12000');
  fireEvent.change(field, { target: { value: 'And the cost?' } });
  fireEvent.submit(field);
  expect(await screen.findByText(/The meeting is busy\./)).toBeInTheDocument();
  expect(field).toHaveValue('And the cost?');
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.submit(field);
  await waitFor(() => expect(field).toHaveValue(''));
  expect(mockMeetings.resume).toHaveBeenLastCalledWith('consult-1', 'And the cost?');
});

it('starts an Ultrateam only after its goal was confirmed', async () => {
  serve(meeting(), [round(1), spoke('g1', 'One.')]);
  mockMeetings.commissionTeam.mockResolvedValue({ teamId: 'team-1', meeting: meeting({ teamIds: ['team-1'] }) });
  show();
  fireEvent.click(within(await card()).getByRole('button', { name: '+ Ultrateam' }));
  const dialog = await screen.findByRole('dialog');
  expect(mockMeetings.commissionTeam).not.toHaveBeenCalled();
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Build it' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Commission Ultrateam' }));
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
    expect(screen.getByRole('status')).toHaveTextContent('Asking…');
    const reads: Array<ReturnType<typeof pending<unknown>>> = [];
    mockMeetings.get.mockImplementation(() => {
      reads.push(pending<unknown>());
      return reads[reads.length - 1].promise;
    });
    await wait(3 * POLL_MS);
    reads[0].resolve({ meeting: meeting(), events: done });
    await wait(0);
    expect(screen.getByRole('status')).toHaveTextContent('Round 1');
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
    expect(screen.getByRole('status')).toHaveTextContent('Round 1');
    slow.resolve({ meeting: running, events: [round(1)] });
    await wait(0);
    expect(screen.getByRole('status')).toHaveTextContent('Round 1');
  });

  it('is not held up for good by a read that never ends', async () => {
    serve(running, [round(1)]);
    render(chat('chat-1'));
    await wait(0);
    mockMeetings.get.mockReturnValueOnce(new Promise(() => undefined)).mockResolvedValue({ meeting: meeting(), events: done });
    await wait(2 * 60_000);
    expect(screen.getByRole('status')).toHaveTextContent('Round 1');
  });

  it('shows the news of the others when one cannot be read, and keeps what it knew of that one', async () => {
    const asked = (id: string, ask: string) => meeting({ id, origin: { conversationId: 'chat-1', ask }, status: 'running' });
    const first = asked('consult-1', 'First question?');
    const second = asked('consult-2', 'Second question?');
    const before = async (id: string) => (id === first.id
      ? { meeting: first, events: [round(1), spoke('g1', 'Kept.')] }
      : { meeting: second, events: [round(1)] });
    mockMeetings.listForConversation.mockResolvedValue([first, second]);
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
    ['one more round', 'Next round', 'resume'],
    ['opening it as a meeting', 'Open as Meeting', 'promoteToMeeting'],
    ['Stop', 'Stop', 'cancel'],
  ] as const)('leaves the chat the person switched to alone when %s in the last chat ends late', async (_what, button, call) => {
    const action = pending<unknown>();
    const other = pending<MeetingRecord[]>();
    serve(call === 'cancel' ? running : meeting(), done);
    mockMeetings[call].mockReturnValue(action.promise);
    mockPush.mockClear();
    const view = render(chat('chat-1'));
    await wait(0);
    fireEvent.click(screen.getByRole('button', { name: button }));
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
    fireEvent.click(screen.getByRole('button', { name: '+ Ultrateam' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Commission Ultrateam' }));
    mockMeetings.listForConversation.mockReset().mockResolvedValue([]);
    view.rerender(chat('chat-2'));
    await wait(0);
    action.resolve({});
    await wait(0);
    expect(mockMeetings.commissionTeam).toHaveBeenCalledTimes(1);
    expect(mockMeetings.listForConversation.mock.calls).toEqual([['chat-2']]);
  });

  it.each([['ended', false], ['failed', true]])('sends one more round once: the button waits until the read after it has %s', async (_how, fails) => {
    serve(meeting(), done);
    render(chat('chat-1'));
    await wait(0);
    const read = pending<unknown>();
    mockMeetings.get.mockReturnValue(read.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Next round' }));
    await wait(0);
    expect(screen.getByRole('button', { name: 'Next round' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next round' }));
    expect(mockMeetings.resume).toHaveBeenCalledTimes(1);
    if (fails) read.reject(new Error('HTTP 500'));
    else read.resolve({ meeting: meeting({ roundNumber: 2 }), events: done });
    await wait(0);
    expect(screen.getByRole('button', { name: 'Next round' })).toBeEnabled();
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
  const cards = () => screen.getAllByRole('region', { name: /^Second opinion/ });
  const open = () => cards().filter((item) => within(item).queryByRole('button', { name: 'Hide the answers' })).map((item) => item.dataset.consultMeeting);
  const chat = (refreshKey: string) => <ChatConsultCard conversationId="chat-1" refreshKey={refreshKey} />;

  it('stand newest first and show the newest five, in whatever order they were saved last', async () => {
    serveAll([at('c3', 3), at('c1', 1), at('c6', 6), at('c2', 2), at('c5', 5), at('c4', 4)]);
    show();
    await screen.findAllByRole('region', { name: /^Second opinion/ });
    expect(cards().map((item) => item.dataset.consultMeeting)).toEqual(['c6', 'c5', 'c4', 'c3', 'c2']);
  });

  it('keep an older one that still runs, beside the newest five', async () => {
    serveAll([at('c7', 7), at('c6', 6), at('c5', 5), at('c4', 4), at('c3', 3), at('c2', 2), at('c1', 1, { status: 'running' })]);
    show();
    await screen.findAllByRole('region', { name: /^Second opinion/ });
    expect(cards().map((item) => item.dataset.consultMeeting)).toEqual(['c7', 'c6', 'c5', 'c4', 'c3', 'c1']);
    expect(within(cards()[5]).getByRole('button', { name: 'Stop' })).toBeEnabled();
  });

  it('start closed, except the newest and one that still runs', async () => {
    serveAll([at('c4', 4), at('c3', 3), at('c2', 2, { status: 'running' }), at('c1', 1)]);
    show();
    await screen.findAllByRole('region', { name: /^Second opinion/ });
    expect(open()).toEqual(['c4', 'c2']);
    const old = within(cards()[3]);
    expect(old.getByRole('status')).toHaveTextContent('Round 1');
    fireEvent.click(old.getByRole('button', { name: 'Show the answers' }));
    expect(open()).toEqual(['c4', 'c2', 'c1']);
  });

  it('do not close by themselves when their round ends or a newer one is asked', async () => {
    const view = render(chat('1'));
    serveAll([at('c2', 2), at('c1', 1, { status: 'running' })]);
    view.rerender(chat('2'));
    await waitFor(() => expect(open()).toEqual(['c2', 'c1']));
    serveAll([at('c2', 2), at('c1', 1)]);
    view.rerender(chat('3'));
    await waitFor(() => expect(within(cards()[1]).getByRole('status')).toHaveTextContent('Round 1'));
    expect(open()).toEqual(['c2', 'c1']);
    fireEvent.click(within(cards()[1]).getByRole('button', { name: 'Hide the answers' }));
    serveAll([at('c3', 3), at('c2', 2), at('c1', 1)]);
    view.rerender(chat('4'));
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect(open()).toEqual(['c3', 'c2']);
  });

  const byId = (id: string) => within(document.querySelector<HTMLElement>(`[data-consult-meeting="${id}"]`)!);

  describe('with a team', () => {
    const working = { teamId: 'team-1', goal: 'Build it', status: 'working', members: [], messages: [], tasks: [] };
    const startTeam = async (id: string) => {
      fireEvent.click(byId(id).getByRole('button', { name: '+ Ultrateam' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Commission Ultrateam' }));
    };

    const mockScroll = jest.fn();
    const scrolledTo = () => mockScroll.mock.contexts.map((element) => (element as HTMLElement).dataset.ultrateam);
    beforeEach(() => {
      mockScroll.mockReset();
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: mockScroll });
    });
    afterEach(() => { Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView'); });

    it.each([['started closed', [at('c2', 2)]], ['was closed by hand', []]])('open and show the team started from a card that %s, and close again for good', async (how, newer) => {
      serveAll([...newer, at('c1', 1)]);
      const view = render(chat('1'));
      await screen.findAllByRole('region', { name: /^Second opinion/ });
      if (how === 'was closed by hand') fireEvent.click(byId('c1').getByRole('button', { name: 'Hide the answers' }));
      expect(open()).not.toContain('c1');
      mockMeetings.listTeams.mockResolvedValue([working]);
      mockMeetings.commissionTeam.mockImplementation(async () => {
        serveAll([...newer, at('c1', 1, { teamIds: ['team-1'] })]);
        return { teamId: 'team-1' };
      });
      await startTeam('c1');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(open()).toContain('c1');
      expect(await byId('c1').findByRole('button', { name: 'Pause team' })).toBeEnabled();
      await waitFor(() => expect(scrolledTo()).toEqual(['team-1']));
      expect(mockScroll).toHaveBeenCalledWith({ block: 'nearest' });

      fireEvent.click(byId('c1').getByRole('button', { name: 'Hide the answers' }));
      serveAll([...newer, at('c1', 1, { teamIds: ['team-1'], roundNumber: 2 })]);
      view.rerender(chat('2'));
      await waitFor(() => expect(byId('c1').getByRole('status')).toHaveTextContent('Round 2'));
      expect(open()).not.toContain('c1');
    });

    it('bring the new team into view only when the card has finished opening, and once', async () => {
      jest.useFakeTimers();
      try {
        const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
        serveAll([at('c2', 2), at('c1', 1)]);
        const view = render(chat('1'));
        await wait(0);
        mockMeetings.listTeams.mockResolvedValue([working]);
        mockMeetings.commissionTeam.mockImplementation(async () => {
          serveAll([at('c2', 2), at('c1', 1, { teamIds: ['team-1'] })]);
          return { teamId: 'team-1' };
        });
        fireEvent.click(byId('c1').getByRole('button', { name: '+ Ultrateam' }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Commission Ultrateam' }));
        await wait(50);
        expect(document.querySelector('[data-ultrateam="team-1"]')).toBeInTheDocument();
        expect(mockScroll).not.toHaveBeenCalled();
        await wait(1_000);
        expect(scrolledTo()).toEqual(['team-1']);
        // Neither an ordinary read, in whatever order, nor opening the card by hand moves anything again.
        mockMeetings.listTeams.mockResolvedValue([{ ...working, teamId: 'team-0' }, working]);
        view.rerender(chat('2'));
        await wait(10_000);
        expect(document.querySelector('[data-ultrateam="team-0"]')).toBeInTheDocument();
        fireEvent.click(byId('c1').getByRole('button', { name: 'Hide the answers' }));
        await wait(1_000);
        fireEvent.click(byId('c1').getByRole('button', { name: 'Show the answers' }));
        await wait(1_000);
        expect(mockScroll).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it('bring a second team into view in a card that is already open', async () => {
      serveAll([at('c1', 1, { teamIds: ['team-1'] })]);
      mockMeetings.listTeams.mockResolvedValue([working]);
      show();
      await screen.findByRole('button', { name: 'Pause team' });
      mockMeetings.listTeams.mockResolvedValue([working, { ...working, teamId: 'team-2' }]);
      mockMeetings.commissionTeam.mockImplementation(async () => {
        serveAll([at('c1', 1, { teamIds: ['team-1', 'team-2'] })]);
        return { teamId: 'team-2' };
      });
      expect(mockScroll).not.toHaveBeenCalled();
      await startTeam('c1');
      await waitFor(() => expect(scrolledTo()).toEqual(['team-2']));
    });

    it('stay closed when the team could not start, and the dialog says why', async () => {
      serveAll([at('c2', 2), at('c1', 1)]);
      show();
      await screen.findAllByRole('region', { name: /^Second opinion/ });
      mockMeetings.commissionTeam.mockRejectedValue(new Error('No agent is ready.'));
      await startTeam('c1');
      expect(await within(screen.getByRole('dialog')).findByText(/No agent is ready\./)).toBeInTheDocument();
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(open()).toEqual(['c2']);
      expect(mockScroll).not.toHaveBeenCalled();
    });

    it('start open when the page is opened again', async () => {
      serveAll([at('c3', 3), at('c2', 2), at('c1', 1, { teamIds: ['team-1'] })]);
      mockMeetings.listTeams.mockResolvedValue([working]);
      show();
      await screen.findAllByRole('region', { name: /^Second opinion/ });
      expect(open()).toEqual(['c3', 'c1']);
      expect(await byId('c1').findByRole('button', { name: 'Pause team' })).toBeEnabled();
      expect(mockScroll).not.toHaveBeenCalled();
    });
  });

  describe('with typed text that was not sent', () => {
    const five = [at('c5', 5), at('c4', 4), at('c3', 3), at('c2', 2), at('c1', 1)];
    const six = [at('c6', 6), ...five];
    const newestFive = ['c6', 'c5', 'c4', 'c3', 'c2'];
    const ids = () => cards().map((item) => item.dataset.consultMeeting);
    const field = () => byId('c1').getByLabelText('Reply to guests for 1 more round');
    const type = (value: string) => fireEvent.change(field(), { target: { value } });
    const start = async () => {
      serveAll(five);
      const view = render(chat('1'));
      await screen.findAllByRole('region', { name: /^Second opinion/ });
      return view;
    };

    it.each([['cleared', ''], ['only spaces', '  ']])('stay beyond the newest five with their news, and go with the next read once the field is %s', async (_how, rest) => {
      const view = await start();
      type('And Wednesday?');
      serveAll([...six.slice(0, -1), at('c1', 1, { roundNumber: 2 })]);
      view.rerender(chat('2'));
      await waitFor(() => expect(ids()).toEqual([...newestFive, 'c1']));
      expect(byId('c1').getByRole('status')).toHaveTextContent('Round 2');
      expect(field()).toHaveValue('And Wednesday?');
      type(rest);
      view.rerender(chat('3'));
      await waitFor(() => expect(ids()).toEqual(newestFive));
    });

    it('go once the text was sent and its round has ended', async () => {
      const view = await start();
      type('And Wednesday?');
      serveAll([...six.slice(0, -1), at('c1', 1, { status: 'running' })]);
      fireEvent.submit(field());
      await waitFor(() => expect(byId('c1').getByRole('status')).toHaveTextContent('Asking…'));
      expect(mockMeetings.resume).toHaveBeenCalledWith('c1', 'And Wednesday?');
      serveAll(six);
      view.rerender(chat('2'));
      await waitFor(() => expect(ids()).toEqual(newestFive));
    });

    it('stay when the text was typed while a read that leaves them out was under way', async () => {
      const view = await start();
      let answer!: () => void;
      const gate = new Promise<void>((resolve) => { answer = resolve; });
      serveAll(six);
      mockMeetings.get.mockImplementation(async (id: string) => {
        await gate;
        return { meeting: six.find((item) => item.id === id), events: [round(1)] };
      });
      view.rerender(chat('2'));
      await waitFor(() => expect(mockMeetings.get).toHaveBeenCalledWith('c6'));
      type('And Wednesday?');
      answer();
      await waitFor(() => expect(ids()).toEqual([...newestFive, 'c1']));
      expect(field()).toHaveValue('And Wednesday?');
    });
  });
});

it('names each second opinion after its question, shortened when long, or after the time when it had none', async () => {
  const asked = (id: string, ask?: string) => meeting({ id, origin: { conversationId: 'chat-1', ...(ask ? { ask } : {}) } });
  const items = [asked('c1', 'Is this safe?'), asked('c2', `Why ${'so '.repeat(200)}long?`), asked('c3')];
  mockMeetings.listForConversation.mockResolvedValue(items);
  mockMeetings.get.mockImplementation(async (id: string) => ({ meeting: items.find((item) => item.id === id), events: [] }));
  show();
  const short = await screen.findByRole('region', { name: 'Second opinion Is this safe?' });
  expect(within(short).getByText('Is this safe?')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: /^Second opinion Why so .{50,150}…$/ })).toBeInTheDocument();
  expect(screen.getByRole('region', { name: /^Second opinion Without a question, .*2026/ })).toBeInTheDocument();
});
