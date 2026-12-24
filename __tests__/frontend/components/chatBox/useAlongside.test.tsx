/** What goes on beside the talk is read when a chat is opened and after a change, never on a timer. */
import { act, renderHook } from '@testing-library/react';

const goalOf = jest.fn();
const teamsOf = jest.fn();
const workflowsOf = jest.fn();
jest.mock('@/frontend/services/chat', () => ({ chatService: { getChatGoal: (id: string) => goalOf(id) } }));
jest.mock('@/frontend/components/Ultrateam/api', () => ({ readChatTeams: (id: string) => teamsOf(id) }));
jest.mock('@/frontend/services/workflows', () => ({ workflowService: { listRuns: (id: string) => workflowsOf(id) } }));

import { useAlongside } from '@/frontend/chat/box/useAlongside';
import { installChangeStream } from '../../../helpers/changeStream';

const passTime = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));
const paused = { runId: 'r1', status: 'paused' };

beforeEach(() => {
  jest.useFakeTimers();
  goalOf.mockReset().mockResolvedValue({ id: 'g1', state: 'active' });
  teamsOf.mockReset().mockResolvedValue([]);
  workflowsOf.mockReset().mockResolvedValue([paused]);
});
afterEach(() => { jest.useRealTimers(); });

it('does not ask again while a goal or a paused workflow only waits, and shows a change at once', async () => {
  const stream = installChangeStream();
  const { result } = renderHook(() => useAlongside('chat-1', undefined));
  await passTime(0);
  expect(result.current.facts).toMatchObject({ goal: { id: 'g1' }, workflows: [paused] });
  await stream.quiet(10 * 60_000, passTime);
  expect(goalOf).toHaveBeenCalledTimes(1);

  workflowsOf.mockResolvedValue([]);
  await act(async () => { stream.changed('workflows'); });
  await passTime(0);
  expect(result.current.facts?.workflows).toEqual([]);
});

it('asks again for a part FLUJO did not answer for, and keeps the rest', async () => {
  installChangeStream();
  goalOf.mockRejectedValueOnce(new Error('busy'));
  const { result } = renderHook(() => useAlongside('chat-1', undefined));
  await passTime(0);
  expect(result.current.facts).toEqual({ workflows: [paused] });
  await passTime(5_000);
  expect(result.current.facts?.goal).toEqual({ id: 'g1', state: 'active' });
});

it('never shows what goes on in the chat that was open before', async () => {
  installChangeStream();
  let answer: (goal: unknown) => void = () => undefined;
  goalOf.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; })).mockResolvedValue(null);
  const { result, rerender } = renderHook(({ chat }) => useAlongside(chat, undefined), { initialProps: { chat: 'chat-1' } });
  rerender({ chat: 'chat-2' });
  await passTime(0);
  await act(async () => { answer({ id: 'old', state: 'active' }); });
  expect(result.current.facts).toEqual({ goal: undefined, workflows: [paused] });
});
