import { act, fireEvent, render, screen, within } from '@testing-library/react';
import WebsitesSettings from '@/frontend/components/Settings/WebsitesSettings';
import type { WebsitesAnswer } from '@/shared/types/websites';

const mockRequest = jest.fn();
jest.mock('@/frontend/utils/request', () => ({
  ...jest.requireActual('@/frontend/utils/request'), request: (...args: unknown[]) => mockRequest(...args),
}));

const SITE = 'https://shop.example';
const nothing: WebsitesAnswer = { allowed: [], turnedAway: [], needsKey: false };
const asked: WebsitesAnswer = { ...nothing, turnedAway: [{ website: SITE, at: Date.UTC(2026, 11, 24, 12) }] };
const allowed: WebsitesAnswer = { ...nothing, allowed: [SITE] };

async function show(...answers: WebsitesAnswer[]): Promise<void> {
  mockRequest.mockReset();
  for (const answer of answers) mockRequest.mockResolvedValueOnce(answer);
  await act(async () => { render(<WebsitesSettings />); });
}
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

it('allows a website that was turned away with one click, and takes it back with another', async () => {
  await show(asked, allowed, nothing);
  expect(within(screen.getByRole('list', { name: 'Turned away' })).getByText(SITE)).toBeInTheDocument();
  expect(screen.getByText(/^Asked last: Dec 24, 2026/)).toBeInTheDocument();
  expect(screen.getByText('No other website may use FLUJO.')).toBeInTheDocument();

  await click(`Allow: ${SITE}`);
  expect(mockRequest).toHaveBeenLastCalledWith('/api/websites', 'POST', { website: SITE });
  expect(screen.getByRole('status')).toHaveTextContent(`${SITE} may use FLUJO now.`);
  expect(within(screen.getByRole('list', { name: 'Allowed' })).getByText(SITE)).toBeInTheDocument();

  await click(`Take back: ${SITE}`);
  expect(mockRequest).toHaveBeenLastCalledWith(`/api/websites?website=${encodeURIComponent(SITE)}`, 'DELETE');
  expect(screen.getByRole('status')).toHaveTextContent(`${SITE} may no longer use FLUJO.`);
  expect(screen.getByText(/No website has asked since FLUJO started/)).toBeInTheDocument();
});

it('says when a choice was not saved and keeps the website where it was', async () => {
  await show(asked);
  mockRequest.mockRejectedValueOnce(new Error('disk'));
  await click(`Allow: ${SITE}`);
  expect(screen.getByRole('alert')).toHaveTextContent('Your change was not saved. Please try again.');
  expect(screen.getByRole('button', { name: `Allow: ${SITE}` })).toBeInTheDocument();
});

it('says in words what a program with a page of its own is', async () => {
  const program = 'A program with a page of its own (file://)';
  await show({ ...nothing, turnedAway: [{ website: 'file://', at: 0 }] }, { ...nothing, allowed: ['file://'] });
  await click(`Allow: ${program}`);
  expect(mockRequest).toHaveBeenLastCalledWith('/api/websites', 'POST', { website: 'file://' });
  expect(screen.getByRole('status')).toHaveTextContent(`${program} may use FLUJO now.`);
  expect(screen.getByRole('button', { name: `Take back: ${program}` })).toBeInTheDocument();
});

it('explains why a page without an address cannot be allowed', async () => {
  await show({ ...nothing, turnedAway: [{ website: 'null', at: 0 }] });
  expect(screen.getByText('A page without an address')).toBeInTheDocument();
  expect(screen.getByText(/so they cannot be allowed/)).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});

it('says that a key decides where keys are used', async () => {
  await show({ ...asked, needsKey: true });
  expect(screen.getByText(/a website that brings a key of this FLUJO is let in/)).toBeInTheDocument();
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
