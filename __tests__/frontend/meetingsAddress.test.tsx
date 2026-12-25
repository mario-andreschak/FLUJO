/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, render } from '@testing-library/react';
import MeetingsPage from '@/app/meetings/page';
import { placeOfMeetingLink } from '@/frontend/utils/chatAddresses';

const replace = jest.fn();
let address = '';
jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(address),
}));

beforeEach(() => replace.mockClear());

it.each([
  ['', '/?list=meetings'],
  ['new=1', '/?meeting='],
  ['new=1&personaId=ida&personaName=Ida', '/?meeting=ida'],
  ['meeting=m1', '/chat?conversation=m1'],
  ['meeting=m1&workspace=shop', '/chat?conversation=m1&workspace=shop'],
])('an address of the old page, "%s", leads to %s', (old, place) => {
  expect(placeOfMeetingLink(new URLSearchParams(old))).toBe(place);
});

const open = async (query: string, answer: () => Promise<unknown>) => {
  address = query;
  global.fetch = (async () => ({ json: answer })) as unknown as typeof fetch;
  render(<MeetingsPage />);
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
  return replace.mock.calls;
};

it('replaces the old address, so Back does not come to it again', async () => {
  expect(await open('meeting=m1', async () => ({ meeting: { id: 'm1' } }))).toEqual([['/chat?conversation=m1']]);
});

it('opens the chat somebody was asked about for a second opinion', async () => {
  expect(await open('meeting=o1', async () => ({ meeting: { id: 'o1', mode: 'consult', origin: { conversationId: 'trip' } } })))
    .toEqual([['/chat?conversation=trip']]);
});

it('also gets there when the server does not say what it was', async () => {
  expect(await open('meeting=m1', async () => { throw new Error('gone'); })).toEqual([['/chat?conversation=m1']]);
});
