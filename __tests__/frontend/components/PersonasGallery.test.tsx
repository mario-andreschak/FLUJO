import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installChangeStream } from '../../helpers/changeStream';

const loadPageMock = jest.fn();
jest.mock('@/frontend/components/Personas/personaQueries', () => ({
  loadPersonaSummaryPage: (...args: unknown[]) => loadPageMock(...args),
  invalidatePersonaSummaryCache: jest.fn(),
}));
jest.mock('@/frontend/components/Personas/PersonaSummaryCard', () => ({
  __esModule: true,
  default: ({ summary }: { summary: { name: string } }) => <div>{summary.name}</div>,
}));

import PersonasGallery from '@/frontend/components/Personas/PersonasGallery';

const cards = (start: number, end: number, suffix = '') => Array.from({ length: end - start }, (_, index) => ({
  id: `persona_${index + start}`, name: `Persona ${index + start}${suffix}`,
}));

let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ advanceTimers: true });
  stream = installChangeStream();
});
afterEach(() => { jest.useRealTimers(); });
const changePersonas = () => act(async () => { stream.changed('personas'); await jest.advanceTimersByTimeAsync(5_000); });

it('refreshes externally changed statuses without dropping cards from already loaded pages', async () => {
  loadPageMock.mockResolvedValueOnce({ items: cards(0, 24), nextCursor: 'page_2', hasMore: true });
  loadPageMock.mockResolvedValueOnce({ items: cards(24, 48), nextCursor: null, hasMore: false });
  loadPageMock.mockResolvedValueOnce({ items: cards(0, 48, ' working'), nextCursor: null, hasMore: false });
  render(<PersonasGallery busy={false} onCreate={() => {}} onTalk={async () => {}} onRestored={() => {}} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
  expect(await screen.findByText('Persona 47')).toBeInTheDocument();
  await changePersonas();
  expect(await screen.findByText('Persona 47 working')).toBeInTheDocument();
  expect(screen.getByText('Persona 0 working')).toBeInTheDocument();
  expect(loadPageMock).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 48, force: true }));
});

it('lets a slow background refresh finish instead of aborting it on another change', async () => {
  let finish!: (value: unknown) => void;
  loadPageMock.mockResolvedValueOnce({ items: cards(0, 1), nextCursor: null, hasMore: false });
  loadPageMock.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  render(<PersonasGallery busy={false} onCreate={() => {}} onTalk={async () => {}} onRestored={() => {}} />);
  expect(await screen.findByText('Persona 0')).toBeInTheDocument();
  await changePersonas();
  await waitFor(() => expect(loadPageMock).toHaveBeenCalledTimes(2));
  const signal = loadPageMock.mock.calls[1][0].signal as AbortSignal;
  await changePersonas();
  expect(loadPageMock).toHaveBeenCalledTimes(2);
  expect(signal.aborted).toBe(false);
  await act(async () => { finish({ items: cards(0, 1, ' working'), nextCursor: null, hasMore: false }); });
  expect(await screen.findByText('Persona 0 working')).toBeInTheDocument();
});
