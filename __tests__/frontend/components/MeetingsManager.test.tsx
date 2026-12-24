import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { MeetingRecord, MeetingStatus } from '@/shared/types/meeting';
import { ENCRYPTION_UNLOCKED_EVENT } from '@/frontend/utils/encryptionLock';
import { installChangeStream } from '../../helpers/changeStream';

const mockService = {
  list: jest.fn(),
  get: jest.fn(),
  create: jest.fn(),
  start: jest.fn(),
  resume: jest.fn(),
  cancel: jest.fn(),
  steer: jest.fn(),
  addPrivateNote: jest.fn(),
  subscribe: jest.fn(),
};
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(window.location.search) }));
jest.mock('@/frontend/services/meetings', () => ({
  get meetingsService() { return mockService; },
}));
jest.mock('@/frontend/components/Meetings/MeetingList', () => ({
  __esModule: true,
  default: ({ meetings, onSelect }: { meetings: Array<{ id: string; title: string }>; onSelect: (id: string) => void }) => (
    <>{meetings.map(({ id, title }) => <button key={id} type="button" onClick={() => onSelect(id)}>Open {title}</button>)}</>
  ),
}));
jest.mock('@/frontend/components/Meetings/MeetingView', () => ({
  __esModule: true,
  default: function MockMeetingView({ meeting, busy, error, onBack, onStart, onStop, onContinue, onFollowup }: {
    meeting: { title: string; status: string };
    busy: boolean;
    error: string | null;
  } & Record<'onBack' | 'onStart' | 'onStop' | 'onContinue' | 'onFollowup', () => void>) {
    const [note, setNote] = useState('');
    return (
      <section aria-label="Open meeting">
        <output>{`${meeting.title}, ${meeting.status}, ${busy ? 'busy' : 'ready'}, ${error ?? 'no error'}`}</output>
        <input aria-label="Message" value={note} onChange={(event) => setNote(event.target.value)} />
        <button type="button" onClick={onBack}>Back</button>
        <button type="button" onClick={onStart}>Start</button>
        <button type="button" onClick={onStop}>Stop</button>
        <button type="button" onClick={onContinue}>Continue</button>
        <button type="button" onClick={onFollowup}>Follow up</button>
      </section>
    );
  },
}));
jest.mock('@/frontend/components/Meetings/MeetingWizard', () => ({
  __esModule: true,
  default: ({ open, initialInput, onSubmit }: { open: boolean; initialInput: unknown; onSubmit: (input: unknown) => void }) => (
    open ? <button type="button" onClick={() => onSubmit(initialInput)}>Create</button> : null
  ),
}));

import MeetingsManager from '@/frontend/components/Meetings';

function meeting(id: string, title: string, status: MeetingStatus = 'completed'): MeetingRecord {
  return { id, title, status, openingPrompt: 'Brief', participants: [], motions: [], policy: {}, createdAt: 1, updatedAt: 1 } as unknown as MeetingRecord;
}

function later<T>() {
  let answer!: (value: T) => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<T>((resolve, reject) => { answer = resolve; fail = reject; });
  return {
    promise,
    answer: (value: T) => act(async () => answer(value)),
    fail: (message: string) => act(async () => fail(new Error(message))),
  };
}

const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const openMeeting = () => screen.getByRole('status').textContent;

describe('MeetingsManager', () => {
  const alpha = meeting('a', 'Alpha');
  const beta = meeting('b', 'Beta', 'draft');

  beforeEach(() => {
    Object.values(mockService).forEach((method) => method.mockReset());
    mockService.list.mockResolvedValue([alpha, beta]);
    mockService.get.mockImplementation(async (id: string) => ({ meeting: id === 'a' ? alpha : beta, events: [] }));
    mockService.subscribe.mockReturnValue({ close: jest.fn() });
    window.history.replaceState({}, '', '/meetings');
  });

  it('keeps the open meeting when an earlier one loads late', async () => {
    const slowAlpha = later<unknown>();
    mockService.get.mockReturnValueOnce(slowAlpha.promise);
    window.history.replaceState({}, '', '/meetings?meeting=a');
    mockService.create.mockResolvedValue(beta);
    mockService.start.mockResolvedValue({ ...beta, status: 'paused' });
    await act(async () => { render(<MeetingsManager />); });

    await press('New meeting');
    await press('Create');
    await slowAlpha.answer({ meeting: alpha, events: [] });

    expect(openMeeting()).toBe('Beta, draft, ready, no error');
  });

  it.each(['Continue', 'Stop', 'Start'])('ignores a late answer to "%s" of a meeting that is no longer open', async (action) => {
    const slow = later<MeetingRecord>();
    mockService.resume.mockReturnValue(slow.promise);
    mockService.cancel.mockReturnValue(slow.promise);
    mockService.start.mockReturnValue(slow.promise);
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    await press(action);
    expect(openMeeting()).toBe('Alpha, completed, busy, no error');
    await press('Back');
    await press('Open Beta');
    expect(openMeeting()).toBe('Beta, draft, ready, no error');

    await slow.answer({ ...alpha, status: 'running' });

    expect(openMeeting()).toBe('Beta, draft, ready, no error');
  });

  it('shows a late error only in the meeting it belongs to', async () => {
    const slow = later<MeetingRecord>();
    mockService.resume.mockReturnValue(slow.promise);
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    await press('Continue');
    await press('Back');
    await press('Open Beta');

    await slow.fail('Alpha has no agents left');

    expect(openMeeting()).toBe('Beta, draft, ready, no error');
  });

  it('still shows a meeting as busy when the person comes back to it', async () => {
    const slow = later<MeetingRecord>();
    mockService.resume.mockReturnValue(slow.promise);
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    await press('Continue');
    await press('Back');
    await press('Open Alpha');
    expect(openMeeting()).toBe('Alpha, completed, busy, no error');

    await slow.fail('No model');

    expect(openMeeting()).toBe('Alpha, completed, ready, No model');
  });

  it('shows why a new meeting could not start, also after the list and the meeting have loaded', async () => {
    const slowDetail = later<unknown>();
    mockService.get.mockReturnValueOnce(slowDetail.promise);
    mockService.create.mockResolvedValue(beta);
    mockService.start.mockRejectedValue(new Error('No model'));
    await act(async () => { render(<MeetingsManager />); });
    await press('New meeting');
    await press('Create');
    expect(openMeeting()).toBe('Beta, draft, ready, No model');

    await slowDetail.answer({ meeting: beta, events: [] });
    expect(openMeeting()).toBe('Beta, draft, ready, No model');
  });

  it('keeps the error of the open meeting when the list is loaded for an earlier one', async () => {
    const slow = later<MeetingRecord>();
    mockService.start.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error('Beta has no model'));
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    await press('Start');
    await press('Back');
    await press('Open Beta');
    await press('Start');

    await slow.answer({ ...alpha, status: 'running' });

    expect(openMeeting()).toBe('Beta, draft, ready, Beta has no model');
  });

  it('shows an error of the list only in the list', async () => {
    const slow = later<MeetingRecord>();
    mockService.start.mockReturnValueOnce(slow.promise);
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    await press('Start');
    await press('Back');
    await press('Open Beta');
    mockService.list.mockRejectedValue(new Error('List failed'));

    await slow.answer({ ...alpha, status: 'running' });
    expect(openMeeting()).toBe('Beta, draft, ready, no error');

    await press('Back');
    expect(screen.getByRole('alert')).toHaveTextContent('List failed');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows the meetings and the open one at once after the password, and a meeting another window made', async () => {
    jest.useFakeTimers();
    const stream = installChangeStream();
    const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
    try {
      mockService.list.mockRejectedValue(new Error('Locked'));
      mockService.get.mockRejectedValue(new Error('Locked'));
      window.history.replaceState({}, '', '/meetings?meeting=a');
      render(<MeetingsManager />);
      await passTime(5 * 60_000);
      expect(screen.getByRole('alert')).toHaveTextContent('Locked');

      mockService.list.mockResolvedValue([alpha]);
      mockService.get.mockResolvedValue({ meeting: alpha, events: [] });
      window.dispatchEvent(new CustomEvent(ENCRYPTION_UNLOCKED_EVENT));
      await passTime(100);
      expect(openMeeting()).toContain('no error');
      await press('Back');
      expect(screen.queryByRole('alert')).toBeNull();

      mockService.list.mockResolvedValue([alpha, beta]);
      stream.changed('meetings');
      await passTime(5_000);
      expect(screen.getByRole('button', { name: 'Open Beta' })).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not go back to "running" when an older answer arrives after Stop', async () => {
    const running = { ...alpha, status: 'running' as const, updatedAt: 2 };
    const stopped = { ...alpha, status: 'cancelled' as const, updatedAt: 3 };
    const olderDetail = later<unknown>();
    mockService.get.mockResolvedValueOnce({ meeting: running, events: [] }).mockReturnValueOnce(olderDetail.promise);
    mockService.cancel.mockResolvedValue(stopped);
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    await press('Stop');
    expect(openMeeting()).toBe('Alpha, cancelled, busy, no error');

    await olderDetail.answer({ meeting: running, events: [] });
    expect(openMeeting()).toBe('Alpha, cancelled, ready, no error');
  });

  it('starts a follow-up meeting with an empty message box', async () => {
    mockService.create.mockResolvedValue(beta);
    mockService.start.mockResolvedValue(beta);
    await act(async () => { render(<MeetingsManager />); });
    await press('Open Alpha');
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Only for Alpha' } });

    await press('Follow up');
    await press('Create');

    expect(openMeeting()).toContain('Beta');
    expect(screen.getByLabelText('Message')).toHaveValue('');
  });
});
