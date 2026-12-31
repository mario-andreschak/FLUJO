import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _setConversationLogDirForTests, appendAsOne } from '@/backend/execution/flow/conversationLog';
import { exchangeSaved, savedAtTheBeginning, savedUpTo, type SavedBySteps } from '@/backend/execution/flow/savedBySteps';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RawExecutionEvent } from '@/shared/types/execution/events';

let folder: string;
let before: string;
let chats = 0;

beforeAll(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-saved-by-steps-'));
  before = _setConversationLogDirForTests(folder);
});

afterAll(async () => {
  _setConversationLogDirForTests(before);
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const says = (id: string): RawExecutionEvent => ({
  type: 'message', message: { id, role: id.startsWith('U') ? 'user' : 'assistant', content: id, timestamp: 1 } as FlujoChatMessage,
});
const sourcesOf = (variables: Record<string, string>): NonNullable<SavedBySteps['variableSources']> =>
  Object.fromEntries(Object.entries(variables).map(([name, value]) => [name, { step: value } as never]));
const saves = (variables: Record<string, string>) => savedAtTheBeginning({ variables, variableSources: sourcesOf(variables) }, 'x')[0];
const task = (content: string) => ({ id: content, content, status: 'done' as const, createdAt: 1, updatedAt: 1 });
const lists = (content: string): RawExecutionEvent => ({ type: 'todo:update', todos: [task(content)] });
const removes = (messageId: string) => ({ type: 'message:removed', messageId }) as RawExecutionEvent;
const begins = { type: 'run:start' } as RawExecutionEvent;
const ends = { type: 'run:done', status: 'completed' } as RawExecutionEvent;
const saved = (variables: Record<string, string>, list?: string): SavedBySteps => ({
  ...(Object.keys(variables).length > 0 ? { variables, variableSources: sourcesOf(variables) } : {}), ...(list ? { todos: [task(list)] } : {}),
});

const twoTurns = [begins, says('U1'), says('A1'), saves({ x: '1' }), lists('a'), ends, begins, says('U2'), says('A2'), saves({ x: '2', y: '1' }), lists('b'), ends];
const stepBeforeAnswer = [says('U1'), begins, saves({ x: '1' }), says('A1'), ends, says('U2'), begins, saves({ x: '2' }), says('A2'), ends];
const wentBack = [says('U1'), says('A1'), saves({ x: '1' }), ends, begins, says('U2'), says('A2'), saves({ x: '2' }), lists('b'), ends,
  removes('U2'), removes('A2'), begins, says('U3'), says('A3'), ends, begins, says('U4'), says('A4'), saves({ x: '4' }), ends];
const copied = [...savedAtTheBeginning(saved({ x: 'first chat' }, 'a'), 'copy'), says('U1'), says('A1'), says('U2'), says('A2'), saves({ x: '2' }), lists('b'), ends];
const olderFlujo = [says('U1'), says('A1'), ends, says('U2'), says('A2'), ends];

it.each<[string, RawExecutionEvent[], SavedBySteps, string[], SavedBySteps]>([
  ['the later answer changed a value, added one, and has another list', twoTurns, saved({ x: '2', y: '1' }, 'b'), ['U1', 'A1'], saved({ x: '1' }, 'a')],
  ['the whole talk is kept', twoTurns, saved({ x: '2', y: '1' }, 'b'), ['U1', 'A1', 'U2', 'A2'], saved({ x: '2', y: '1' }, 'b')],
  ['nothing is kept', twoTurns, saved({ x: '2', y: '1' }, 'b'), [], {}],
  ['a step saves before the AI answers', stepBeforeAnswer, saved({ x: '2' }), ['U1', 'A1'], saved({ x: '1' })],
  ['an answer that was taken out saved something', wentBack, saved({ x: '4' }), ['U1', 'A1', 'U3', 'A3'], saved({ x: '1' })],
  ['the chat is a copy and goes back behind its own first answer', copied, saved({ x: '2' }, 'b'), ['U1', 'A1'], saved({ x: 'first chat' }, 'a')],
  ['the chat is a copy and nothing of it is kept', copied, saved({ x: '2' }, 'b'), [], saved({ x: 'first chat' }, 'a')],
  ['an older FLUJO did not write down who saved what', olderFlujo, saved({ x: 'old' }, 'old'), ['U1', 'A1'], saved({ x: 'old' }, 'old')],
])('knows what was saved at that point: %s', async (_case, events, now, kept, expected) => {
  const chat = `saved-${++chats}`;
  await appendAsOne({ conversationId: chat, messages: [], trackingInfo: { executionId: 'x', startTime: 1, nodeExecutionTracker: [] } } as unknown as SharedState, events);
  expect(await savedUpTo(chat, now, kept.map(id => ({ id })))).toEqual(expected);
});

it('gives what was there for the undo, and lets the instructions be written anew only when something changed', () => {
  const state = { ...saved({ x: '2' }, 'b'), frozenSystemPrompts: { step: 'x is 2' } } as unknown as SharedState;
  expect(exchangeSaved(state, saved({ x: '2' }, 'b'))).toBeUndefined();
  expect(state.frozenSystemPrompts).toEqual({ step: 'x is 2' });
  const earlier = exchangeSaved(state, saved({ x: '1' }));
  expect(state).toMatchObject({ variables: { x: '1' }, todos: undefined, frozenSystemPrompts: undefined });
  expect(earlier).toEqual(saved({ x: '2' }, 'b'));
  exchangeSaved(state, earlier!);
  expect(state).toMatchObject(saved({ x: '2' }, 'b'));
});
