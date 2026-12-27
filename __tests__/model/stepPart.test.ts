/**
 * A step of a long chat works only with the messages its checkpoint does not cover (#2119). What the AI gets is, byte for
 * byte, what it got when every step read the whole chat.
 */
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SharedState } from '@/backend/execution/flow/types';
import { stripHandoffPlumbing, toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { withoutDisabledMessages } from '@/backend/execution/flow/disabledMessages';
import { finalizeModelInputMaterialization, prepareModelInputMaterialization } from '@/backend/execution/flow/materializeModelInput';
import type { ContextBudget } from '@/backend/execution/flow/context/budget';
import type { ContextCheckpoint } from '@/backend/execution/flow/context/checkpoint';
import { partOfChat } from '@/backend/execution/flow/context/stepPart';
import { buildTurnContext, type TurnContextDeps } from '@/backend/execution/flow/context/turnContext';

jest.setTimeout(120_000);

type InputMode = 'full-history' | 'latest-message' | 'isolated';
const INPUT_MODES: InputMode[] = ['full-history', 'latest-message', 'isolated'];
const system: FlujoChatMessage = { id: 'process-system:a', role: 'system', content: 'You are careful.', timestamp: 0 };
const budget: ContextBudget = { limits: [{ name: 'model-window', limit: 6_000, measure: messages => JSON.stringify(messages).length }] };
const appContexts = { 'srv::ui://app/one': { content: [{ type: 'text', text: 'The person looks at row 7.' }] } };

/** The same numbers every time, so a chat that fails can be looked at again. */
function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
  return { chance: (share: number) => next() < share, upTo: (most: number) => Math.floor(next() * most) };
}

/** A chat as people and AIs make them: tools, pictures, hand-offs, steering, helpers, words of the person that are switched off. */
class RandomChat {
  readonly messages: FlujoChatMessage[] = [];
  private count = 0;
  constructor(private readonly random: ReturnType<typeof dice>) {}

  private add(message: Partial<FlujoChatMessage>): FlujoChatMessage {
    const made = { id: `m${++this.count}`, timestamp: 1_700_000_000_000 + this.count * 1_000, ...message } as FlujoChatMessage;
    this.messages.push(made);
    return made;
  }

  private text(about: string): string {
    return `${about} ${this.count} `.padEnd(20 + this.random.upTo(400), 'text ');
  }

  ask(): void {
    const { random } = this;
    this.add({
      role: 'user', content: random.chance(0.1) ? 'Never delete anything in the folder prod.' : this.text('Please do'),
      ...(random.chance(0.7) ? { clock: '[Clock: 2026-12-26 10:00 (UTC)]' } : {}),
      ...(this.count && random.chance(0.1) ? { disabled: true } : {}),
    });
  }

  steer(): void {
    this.add({ role: 'user', content: this.text('No, rather'), injected: true });
  }

  answer(node: string): void {
    this.add({ role: 'assistant', content: this.text('Done'), processNodeId: node });
  }

  useTools(node: string): void {
    const { random } = this;
    const calls = Array.from({ length: 1 + random.upTo(2) }, (_, index) => ({
      id: `call-${this.count}-${index}`, type: 'function' as const,
      function: { name: random.chance(0.5) ? 'read_file' : 'edit_file', arguments: JSON.stringify({ path: `src/${this.count}` }) },
    }));
    if (random.chance(0.1)) calls.push({ id: `call-${this.count}-hand`, type: 'function', function: { name: 'handoff_to_other', arguments: '{}' } });
    const disabled = random.chance(0.05) ? { disabled: true as const } : {};
    this.add({ role: 'assistant', content: random.chance(0.3) ? this.text('I look at') : '', tool_calls: calls, processNodeId: node, ...disabled });
    for (const call of calls) {
      this.add({ role: 'tool', tool_call_id: call.id, content: random.chance(0.1) ? 'Error: not there' : this.text('Result'), processNodeId: node,
        ...(random.chance(0.1) ? { media: [{ type: 'image', mimeType: 'image/png', url: `data:image/png;base64,${'A'.repeat(random.upTo(80))}` }] } : {}) });
    }
    if (random.chance(0.1)) this.add({ role: 'assistant', content: 'a helper at work', depth: 1 });
  }
}

/** Summary and archive answer from what they are given, and sometimes fail the way real ones do. */
function foldDeps(failsNow: () => { summary: boolean; archive: boolean }): TurnContextDeps {
  const digest = (value: unknown) => {
    const text = JSON.stringify(value);
    let sum = 7;
    for (let index = 0; index < text.length; index++) sum = (sum * 31 + text.charCodeAt(index)) % 1_000_000_007;
    return `${text.length}-${sum}`;
  };
  return {
    now: () => 1_800_000_000_000,
    summarize: async asked => (failsNow().summary ? undefined : `Summary of ${digest(asked)}.`),
    archive: async (messages, ranges) => (failsNow().archive ? undefined : {
      uri: `flujo://run/${digest([messages, ranges])}`,
      ranges: [...ranges, { resourceUri: `flujo://run/${digest(messages)}`, sourceMessageCount: messages.length, level: 0 }],
    }),
  };
}

interface Step { inputMode: InputMode; collapsed: ReadonlySet<string>; contexts: typeof appContexts | undefined }

function project(messages: readonly FlujoChatMessage[], { inputMode, collapsed, contexts }: Step): FlujoChatMessage[] {
  const base = prepareModelInputMaterialization({ canonicalMessages: messages, systemMessage: system, collapsedNodeIds: collapsed });
  const { scoped } = finalizeModelInputMaterialization({
    ...base, systemContent: String(system.content), inputMode, isolatedPrompt: 'Do your part.', mcpAppContexts: contexts,
  });
  return stripHandoffPlumbing(scoped);
}

const bytes = (wire: FlujoChatMessage[]) => JSON.stringify(toApiMessages(wire), null, 1);

async function sendFromPart(state: SharedState, step: Step, deps: TurnContextDeps) {
  const part = partOfChat(state, 'a', step.inputMode, true);
  const whole = jest.fn(async () => project(part.all, step));
  const result = await buildTurnContext({ messages: project(part.messages, step), previous: part.checkpoint, budget, whole }, deps);
  if (result.checkpointChanged) state.contextCheckpoints = { ...state.contextCheckpoints, [`a:${part.view}`]: result.checkpoint! };
  return { result, part, whole };
}

async function sendFromWholeChat(chat: readonly FlujoChatMessage[], step: Step, saved: ContextCheckpoint | undefined, deps: TurnContextDeps) {
  const messages = project(chat, step);
  const previous = messages.some(({ id }) => id === saved?.boundaryId) ? saved : undefined;
  return buildTurnContext({ messages, previous, budget }, deps);
}

it.each(INPUT_MODES)('gives the AI the same bytes as the whole chat (%s)', async inputMode => {
  let folds = 0, small = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const random = dice(seed);
    const chat = new RandomChat(random);
    const collapsed = new Set(random.chance(0.3) ? ['b'] : []);
    let failsNow = { summary: false, archive: false };
    const deps = foldDeps(() => failsNow);
    const state = { messages: chat.messages } as unknown as SharedState;
    let saved: ContextCheckpoint | undefined;
    for (let turn = 0; turn < 12; turn++) {
      chat.ask();
      if (random.chance(0.3)) { chat.useTools('b'); chat.answer('b'); }
      for (let round = random.upTo(12); round >= 0; round--) {
        failsNow = { summary: random.chance(0.15), archive: random.chance(0.15) };
        const step: Step = { inputMode, collapsed, contexts: random.chance(0.2) ? appContexts : undefined };
        const expected = await sendFromWholeChat(chat.messages, step, saved, deps);
        const { result, part } = await sendFromPart(state, step, deps);
        expect({ seed, turn, round, wire: bytes(result.wire), checkpoint: result.checkpoint })
          .toEqual({ seed, turn, round, wire: bytes(expected.wire), checkpoint: expected.checkpoint });
        saved = expected.checkpoint;
        if (result.rolled) folds++;
        if (part.messages.length < chat.messages.length / 2) small++;
        if (round && random.chance(0.08)) chat.steer();
        if (round) chat.useTools('a');
      }
      chat.answer('a');
      if (random.chance(0.1)) chat.answer('b');
    }
  }
  expect(folds).toBeGreaterThan(50);
  expect(small).toBeGreaterThan(500);
});

describe('a chat with a checkpoint', () => {
  const step: Step = { inputMode: 'full-history', collapsed: new Set(), contexts: undefined };
  const text = (about: string) => `${about} `.padEnd(700, 'text ');
  const turn = (number: number): FlujoChatMessage[] => [
    { id: `ask-${number}`, role: 'user', content: text(`Question ${number}`), timestamp: number * 2 },
    { id: `answer-${number}`, role: 'assistant', content: text(`Answer ${number}`), timestamp: number * 2 + 1, processNodeId: 'a' },
  ];
  const chatOf = (turns: number) => Array.from({ length: turns }, (_, index) => turn(index)).flat();

  async function folded(turns: number, fails = { summary: false, archive: false }) {
    const state = { messages: chatOf(turns) } as unknown as SharedState;
    const { result } = await sendFromPart(state, step, foldDeps(() => fails));
    expect(result.rolled).toBe(true);
    state.messages.push(...turn(turns));
    return state;
  }

  it('is read from the end of the checkpoint on, however long it is', async () => {
    for (const turns of [20, 2_000]) {
      const state = await folded(turns);
      const read = new Set<string>();
      state.messages = state.messages.map(message => Object.defineProperty({ ...message }, 'content', {
        enumerable: true, get: () => { read.add(message.id); return message.content; },
      }));
      const { part, whole } = await sendFromPart(state, step, foldDeps(() => ({ summary: false, archive: false })));
      expect(part.messages.length).toBeLessThan(10);
      expect(part.messages.length + part.leftOut).toBe(state.messages.length);
      expect(read.size).toBe(part.messages.length);
      expect(whole).not.toHaveBeenCalled();
    }
  });

  it('is read whole once when a fold has to make up for a summary or an archive that failed', async () => {
    for (const failed of ['summary', 'archive'] as const) {
      const state = await folded(20, { summary: false, archive: false, [failed]: true });
      const deps = foldDeps(() => ({ summary: false, archive: false }));
      expect((await sendFromPart(state, step, deps)).whole).not.toHaveBeenCalled();
      for (let number = 21; number < 24; number++) state.messages.push(...turn(number));
      const { result, whole } = await sendFromPart(state, step, deps);
      expect(result.rolled).toBe(true);
      expect(whole).toHaveBeenCalledTimes(1);
    }
  });

  it('goes on from the further one of the two checkpoints an earlier version saved', async () => {
    const early = (await folded(20)).contextCheckpoints!['a:full-history'];
    const state = await folded(40);
    const late = state.contextCheckpoints!['a:full-history'];
    state.contextCheckpoints = { 'a:full-history': early, 'a:node-projected': late, 'b:node-projected': early };
    expect(partOfChat(state, 'a', 'full-history', true).checkpoint).toBe(late);
    expect(state.contextCheckpoints).toEqual({ 'a:full-history': late, 'b:node-projected': early });
  });

  it('is whole again after it went back to before the checkpoint, and for a step that does not fold', async () => {
    const state = await folded(20);
    expect(partOfChat(state, 'a', 'full-history', false)).toMatchObject({ messages: state.messages, leftOut: 0 });
    expect(state.contextCheckpoints).toBeDefined();
    state.messages = state.messages.slice(0, 6);
    expect(partOfChat(state, 'a', 'full-history', true)).toMatchObject({ messages: state.messages, leftOut: 0 });
    expect(state.contextCheckpoints).toBeUndefined();
  });
});
