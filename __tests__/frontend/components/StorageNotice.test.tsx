import { act, render, screen } from '@testing-library/react';
import StorageNotice from '@/frontend/components/StorageNotice';
import type { StorageStatus } from '@/shared/types/waitingSave';
import { installChangeStream } from '../../helpers/changeStream';

const status = jest.fn<StorageStatus, []>();
const passTime = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

let stream: ReturnType<typeof installChangeStream>;
beforeEach(() => {
  jest.useFakeTimers();
  stream = installChangeStream();
  globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => status() })) as unknown as typeof fetch;
});
afterEach(() => { jest.useRealTimers(); });

it('says on every page what is not saved yet and why, until it is saved', async () => {
  status.mockReturnValue({ traceNotWritten: true, workWaitsForMemory: true, waiting: [
    { kind: 'goal', id: 'a', problem: 'full' }, { kind: 'goal', id: 'b', problem: 'full' }, { kind: 'team', id: 'c', problem: 'full' },
  ] });
  render(<StorageNotice />);
  await passTime(0);
  expect(screen.getAllByRole('alert')).toHaveLength(3);
  expect(screen.getByText(/^New work waits: FLUJO has too little free memory/)).toBeInTheDocument();
  expect(screen.getByText(/Waiting: the goal of a chat, an AI team\./)).toBeInTheDocument();

  status.mockReturnValue({ traceNotWritten: false, workWaitsForMemory: false, waiting: [] });
  await act(async () => { stream.open()[0].hello(); stream.open()[0].changed('saving'); });
  await passTime(5_000);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
