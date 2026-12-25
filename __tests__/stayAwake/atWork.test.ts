import { registerCancellableRun } from '@/backend/execution/flow/cancellationCoordinator';
import { noteChatWork } from '@/backend/execution/flow/chatWork';
import type { FollowedEvent } from '@/backend/execution/flow/chatNews';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import type { PendingInput } from '@/backend/execution/flow/pendingInputs';
import type { SharedState } from '@/backend/execution/flow/types';
import { asTaskOfMachine } from '@/backend/services/fleet/activity';
import { LastingJobs } from '@/backend/services/lastingJobs';
import { isAnythingAtWork } from '@/backend/services/stayAwake/atWork';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import { newChat, saveChat } from '../helpers/chatOnDisk';

const mockIsTeamAtWork = jest.fn(() => false);
jest.mock('@/backend/services/ultrateam/teamRunner', () => ({ isAnyTeamAtWork: () => mockIsTeamAtWork() }));

const HOUR = 60 * 60_000;
const releases: Array<() => void> = [];

async function begin(conversationId?: string, state?: Partial<SharedState>, workspace = DEFAULT_WORKSPACE): Promise<() => void> {
  const { release } = await runWithWorkspace(workspace, () => registerCancellableRun({ conversationId }));
  if (conversationId && state) runWithWorkspace(workspace, () => getConversationStates().set(conversationId, state as SharedState));
  releases.push(release);
  return release;
}

const call = (id: string) => ({ id, type: 'function' as const, function: { name: 'tool', arguments: '{}' } });
const asks = (toolCallId: string) => ({ kind: 'approval', id: `ask-${toolCallId}`, toolCallId }) as PendingInput;
const working = (calls: string[], asked: string[]): Partial<SharedState> => ({
  status: 'running',
  messages: [{ id: 'm', role: 'assistant', content: null, tool_calls: calls.map(call), timestamp: 1 }] as SharedState['messages'],
  pendingInputs: asked.map(asks),
});

afterEach(() => {
  while (releases.length) releases.pop()!();
  getConversationStates().clear();
  mockIsTeamAtWork.mockReturnValue(false);
});

it('is at rest while nothing runs, also when a chat was left behind as running', async () => {
  getConversationStates().set('left', working([], []) as SharedState);
  expect(await isAnythingAtWork()).toBe(false);
});

it.each([[DEFAULT_WORKSPACE], ['another-workspace']])('is at work from the start of a run to its end in the workspace %s', async (workspace) => {
  const end = await begin('chat', working(['a'], []), workspace);
  expect(await isAnythingAtWork()).toBe(true);
  end();
  expect(await isAnythingAtWork()).toBe(false);
});

it('counts a run that has no chat', async () => {
  await begin();
  expect(await isAnythingAtWork()).toBe(true);
});

it('is at rest while a chat only waits for a person, and at work again with another call beside it', async () => {
  await begin('chat', working(['a'], ['a']));
  expect(await isAnythingAtWork()).toBe(false);
  getConversationStates().set('chat', working(['a', 'b'], ['a']) as SharedState);
  expect(await isAnythingAtWork()).toBe(true);
});

it('is at work while an app is installed or a backup is made', async () => {
  let finish!: () => void;
  const jobs = new LastingJobs({ folder: 'jobs-of-a-test', isAtWork: () => true, work: () => new Promise<void>(resolve => { finish = resolve; }) });
  await jobs.start({ id: 'job' });
  expect(await isAnythingAtWork()).toBe(true);
  finish();
  await jobs.ended('job');
  expect(await isAnythingAtWork()).toBe(false);
});

it('is at work while one helper goes on although another one asks the person', async () => {
  await begin('asks', working(['a'], ['a']));
  await begin('works', working(['b'], []));
  expect(await isAnythingAtWork()).toBe(true);
});

it('waits awake for an AI that takes work again tonight, and lets the computer sleep when that takes days', async () => {
  await begin('chat', working([], []));
  const event = (type: string, more: object = {}) => ({ type, conversationId: 'chat', seq: 1, timestamp: 1, ...more }) as FollowedEvent;
  noteChatWork(event('run:start'));
  const failure = { message: 'Too many requests' };
  noteChatWork(event('recovery:retry', { retryAt: Date.now() + 5 * HOUR, failure }));
  expect(await isAnythingAtWork()).toBe(true);
  noteChatWork(event('recovery:retry', { retryAt: Date.now() + 100 * HOUR, failure }));
  expect(await isAnythingAtWork()).toBe(false);
  noteChatWork(event('run:done'));
});

it('waits awake for a chat that stands still until its AI takes work again tonight, and sleeps when that takes days', async () => {
  const pause = (hours: number) => ({ kind: 'pause', id: 'pause', resumesAt: Date.now() + hours * HOUR, askedAt: 1, askedBy: { kind: 'model' }, text: '' }) as PendingInput;
  const paused = { ...newChat('paused'), status: 'awaiting_tool_approval' as const };
  await openConversationIndex();
  await saveChat({ ...paused, pendingInputs: [pause(5)] });
  expect(await isAnythingAtWork()).toBe(true);
  await saveChat({ ...paused, pendingInputs: [pause(100)] });
  expect(await isAnythingAtWork()).toBe(false);
});

it('lets the computer sleep when a chat cannot go on although its time has come, as with an agent that is turned off', async () => {
  const resumesAt = Date.now();
  const pause = { kind: 'pause', id: 'pause', resumesAt, askedAt: 1, askedBy: { kind: 'model' }, text: '' } as PendingInput;
  await openConversationIndex();
  await saveChat({ ...newChat('paused'), status: 'awaiting_tool_approval', pendingInputs: [pause] });
  expect(await isAnythingAtWork(resumesAt + 60_000)).toBe(true);
  expect(await isAnythingAtWork(resumesAt + 5 * 60_000)).toBe(false);
});

it('is at work while a team is', async () => {
  mockIsTeamAtWork.mockReturnValue(true);
  expect(await isAnythingAtWork()).toBe(true);
});

it('stays there for a linked machine between its calls, until it has not used this one for a while', async () => {
  await asTaskOfMachine(async () => undefined);
  const at = Date.now();
  expect(await isAnythingAtWork(at + 20 * 60_000)).toBe(true);
  expect(await isAnythingAtWork(at + 40 * 60_000)).toBe(false);
});
