/** @jest-environment-options {"url": "http://192.168.1.20:4200/"} */
import { act, render, screen } from '@testing-library/react';
import NotReachedNotice from '@/frontend/components/NotReachedNotice';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { installChangeStream } from '../../helpers/changeStream';

function Page() {
  useUpToDate(['chats'], () => undefined);
  return <NotReachedNotice />;
}

it('another device reads that FLUJO was closed for it, and goes on once it is open again', async () => {
  const stream = installChangeStream();
  global.fetch = jest.fn(async () => { throw new TypeError('Failed to fetch'); }) as never;
  render(<Page />);
  await act(async () => undefined);
  await act(async () => { stream.open()[0].hello(); });
  await act(async () => { stream.changed('closed'); });
  expect(screen.queryByRole('status')).toBeNull();
  await act(async () => { stream.open()[0].onerror?.(); });
  expect(screen.getByText(/FLUJO was closed for other devices/)).toBeInTheDocument();
  global.fetch = jest.fn(async () => ({ ok: true })) as never;
  await act(async () => { window.dispatchEvent(new Event('online')); });
  await act(async () => { stream.open()[0].hello(); });
  expect(screen.queryByText(/FLUJO was closed for other devices/)).toBeNull();
});
