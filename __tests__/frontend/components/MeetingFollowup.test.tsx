/** @jest-environment jsdom */
/** The Meetings page: which meeting it opens with, and "Follow-up", which hands every participant to the wizard. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import MeetingsManager from '@/frontend/components/Meetings';
import { NEW_MEETING_PATH, personaMeetingPath } from '@/frontend/components/Meetings/meetingLaunchIntent';
import { DEFAULT_MEETING_POLICY, type CreateMeetingInput, type MeetingRecord } from '@/shared/types/meeting';

const mockSearch = jest.fn(() => window.location.search);
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockSearch()) }));
const mockGet = jest.fn();
jest.mock('@/frontend/services/meetings', () => ({ meetingsService: { list: async () => [], get: (id: string) => mockGet(id) } }));
jest.mock('@/frontend/components/Meetings/MeetingView', () => ({
  __esModule: true, default: ({ onFollowup }: { onFollowup: () => void }) => <button type="button" onClick={onFollowup}>Follow-up</button>,
}));
const mockWizard = jest.fn();
jest.mock('@/frontend/components/Meetings/MeetingWizard', () => ({
  __esModule: true, default: (props: { open: boolean; initialInput: CreateMeetingInput | null }) => { mockWizard(props); return null; },
}));

beforeEach(() => {
  mockGet.mockReset();
  mockWizard.mockReset();
  mockSearch.mockReset().mockImplementation(() => window.location.search);
});

describe('reached by a click in the app, while the window still has the address of the last page', () => {
  // Next writes the new address only after the first render of the new page (HistoryUpdater in its app-router.js).
  beforeEach(() => { window.history.replaceState(null, '', '/chat?conversation=c-1'); });

  it('opens the meeting of the link', async () => {
    mockSearch.mockReturnValue('?meeting=m-1');
    mockGet.mockReturnValue(new Promise(() => undefined));
    render(<MeetingsManager />);
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith('m-1'));
  });

  it('opens the wizard for the Persona of the link', () => {
    mockSearch.mockReturnValue(personaMeetingPath({ id: 'persona_1', name: 'Ada' }).split('?')[1]);
    render(<MeetingsManager />);
    const { open, initialInput } = mockWizard.mock.lastCall![0];
    expect(open).toBe(true);
    expect(initialInput.participants[0]).toEqual(expect.objectContaining({ personaId: 'persona_1' }));
  });
});

it('opens the setup of a new meeting once at the address another machine opens', async () => {
  window.history.replaceState(null, '', NEW_MEETING_PATH);
  const { unmount } = render(<MeetingsManager />);
  await act(async () => undefined);
  expect(mockWizard.mock.lastCall![0]).toMatchObject({ open: true, initialInput: { title: '', openingPrompt: '', participants: [] } });
  expect(window.location.pathname + window.location.search).toBe('/meetings');

  unmount();
  render(<MeetingsManager />);
  await act(async () => undefined);
  expect(mockWizard.mock.lastCall![0].open).toBe(false);
});

it('keeps the model, Fleet and A2A participants in a follow-up meeting', async () => {
  const fleet = { machineId: 'm_fly', machineName: 'Fly.io 1', target: 'flow-Coder', targetKind: 'agent' as const };
  const a2a = { peerId: 'peer_1', peerName: 'Research peer', skillId: 'read' };
  const joined = { role: 'participant' as const, status: 'idle' as const, lastDeliveredSeq: 3, conversationId: 'c' };
  const meeting = {
    version: 1, id: 'm-1', title: 'Launch', openingPrompt: 'Compare.', status: 'completed', phase: 'closed', roundNumber: 1,
    participants: [
      { ...joined, id: 'p_model', name: 'Big model', modelId: 'model_big' },
      { ...joined, id: 'p_fleet', name: 'Coder · Fly.io 1', modelId: 'saved_here', fleet },
      { ...joined, id: 'p_peer', name: 'Research peer', a2a },
    ],
    policy: { ...DEFAULT_MEETING_POLICY }, motions: [], lastEventSeq: 3, createdAt: 1, updatedAt: 1,
  } as unknown as MeetingRecord;
  mockGet.mockResolvedValue({ meeting, events: [] });
  window.history.replaceState(null, '', '/meetings?meeting=m-1');

  render(<MeetingsManager />);
  fireEvent.click(await screen.findByRole('button', { name: 'Follow-up' }));

  const { open, initialInput } = mockWizard.mock.lastCall![0];
  expect(open).toBe(true);
  expect(initialInput.parentMeetingId).toBe('m-1');
  expect(initialInput.participants).toEqual([
    expect.objectContaining({ id: 'p_model', modelId: 'model_big' }),
    expect.objectContaining({ id: 'p_fleet', modelId: 'saved_here', fleet }),
    expect.objectContaining({ id: 'p_peer', a2a }),
  ]);
});
