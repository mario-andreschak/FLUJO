/** @jest-environment jsdom */
import { render, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import BreakoutPanel from '@/frontend/components/Meetings/BreakoutPanel';
import type { MeetingEvent, MeetingRecord } from '@/shared/types/meeting';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children?: React.ReactNode }) => <>{children}</> }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
const mockGet = jest.fn().mockResolvedValue({ meeting: {}, events: [] });
jest.mock('@/frontend/services/meetings', () => ({ meetingsService: { get: (id: string) => mockGet(id) } }));

const started = (childMeetingId: string, childKind?: string) => ({
  type: 'breakout:started', eventId: childMeetingId, childMeetingId, participantIds: [], topic: childMeetingId, ...(childKind ? { childKind } : {}),
}) as unknown as MeetingEvent;

it('reads side rooms as meetings, never an attached Ultrateam', async () => {
  render(<BreakoutPanel meeting={{ id: 'm', participants: [] } as unknown as MeetingRecord} events={[started('room-1'), started('team-1', 'ultrateam')]} />);
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith('room-1'));
  expect(mockGet).not.toHaveBeenCalledWith('team-1');
});
