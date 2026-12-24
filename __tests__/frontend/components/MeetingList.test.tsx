/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import MeetingList from '@/frontend/components/Meetings/MeetingList';
import type { MeetingSummary } from '@/shared/types/meeting';

const item = (id: string, title: string, mode?: 'consult') => ({
  id, title, status: 'completed', roundNumber: 1, participantCount: 2, participantNames: ['Ada', 'Grace'], updatedAt: 1, createdAt: 1, ...(mode ? { mode } : {}),
}) as unknown as MeetingSummary;
const show = (meetings: MeetingSummary[]) => render(<MeetingList meetings={meetings} loading={false} onSelect={jest.fn()} onCreate={jest.fn()} />);

it('leaves second opinions out of the meetings until the person wants to see them', () => {
  show([item('m1', 'Launch plan'), item('m2', 'Asked in a chat', 'consult')]);
  expect(screen.getByText('Launch plan')).toBeInTheDocument();
  expect(screen.queryByText('Asked in a chat')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: 'Show second opinions from chats (1)' }));
  expect(screen.getByText('Asked in a chat')).toBeInTheDocument();
});

it('invites to a first meeting when there are only second opinions, which can still be shown', () => {
  show([item('m2', 'Asked in a chat', 'consult')]);
  expect(screen.getByRole('button', { name: 'New meeting' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('switch', { name: 'Show second opinions from chats (1)' }));
  expect(screen.getByText('Asked in a chat')).toBeInTheDocument();
});

it('has no switch without second opinions', () => {
  show([item('m1', 'Launch plan')]);
  expect(screen.queryByRole('switch')).not.toBeInTheDocument();
});
