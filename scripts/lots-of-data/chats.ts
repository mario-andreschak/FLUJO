import { deflateSync, crc32 } from 'node:zlib';
import type { SharedState } from '@/backend/execution/flow/types';
import { appendAsOne } from '@/backend/execution/flow/conversationLog';
import { withRightAtRest } from '@/backend/execution/flow/executionAuthority';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { eventsOfShownMessages } from '@/backend/execution/flow/shownMessages';
import { changeConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { humanTaskDigest } from '@/backend/execution/flow/humanTask';
import { putHumanTaskEntry } from '@/backend/services/humanTasks/humanTaskIndex';
import { writeChatProjectRecord } from '@/backend/services/projects/chatProjectBindings';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RecoveryClassification, RecoveryRecord } from '@/shared/types/execution/events';
import type { Flow } from '@/shared/types/flow';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import type { StorageKey } from '@/shared/types/storage';
import { Dice, atMoment, idFrom as uuid } from './repeatable';
import type { Size } from './sizes';
import { answerOf, longAnswerOf, nameOf, sentencesOf } from './words';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function chunkOf(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type), data]);
  const frame = Buffer.alloc(8);
  frame.writeUInt32BE(data.length, 0);
  frame.writeUInt32BE(crc32(body), 4);
  return Buffer.concat([frame.subarray(0, 4), body, frame.subarray(4)]);
}

/** A small picture of coloured stripes, as a data address. */
function pictureOf(dice: Dice): string {
  const [width, height] = dice.oneOf([[480, 320], [320, 640], [960, 240], [64, 64]]);
  const colours = Array.from({ length: 8 }, () => dice.bytes(3));
  const rows = Array.from({ length: height }, (_, y) => Buffer.concat([
    Buffer.from([0]), ...Array.from({ length: width }, (_unused, x) => colours[Math.floor((x + y) / 40) % colours.length]),
  ]));
  const size = Buffer.alloc(13);
  size.writeUInt32BE(width, 0);
  size.writeUInt32BE(height, 4);
  size.set([8, 2], 8);
  const file = [Buffer.from('89504e470d0a1a0a', 'hex'), chunkOf('IHDR', size), chunkOf('IDAT', deflateSync(Buffer.concat(rows))), chunkOf('IEND', Buffer.alloc(0))];
  return `data:image/png;base64,${Buffer.concat(file).toString('base64')}`;
}

type ToolCalls = NonNullable<FlujoChatMessage['tool_calls']>;

function toolCallsOf(dice: Dice, count: number): ToolCalls {
  return Array.from({ length: count }, () => ({
    id: `call_${uuid(dice).replaceAll('-', '')}`,
    type: 'function',
    function: { name: `filesystem__${dice.oneOf(['read_file', 'write_file', 'list_directory', 'search_files'])}`, arguments: JSON.stringify({ path: `/projects/${dice.below(90)}/notes.md` }) },
  }));
}

const wherefrom = (calls: ToolCalls): FlujoChatMessage['mcpToolCalls'] => Object.fromEntries(
  calls.map(call => [call.id, { serverName: 'filesystem', toolName: call.function.name.replace('filesystem__', '') }]),
);

type Each<Message> = Message extends unknown ? Omit<Message, 'id' | 'timestamp'> : never;
type MessageBody = Each<FlujoChatMessage>;

/** `count` messages between two moments: questions, answers, and tools used on the way. */
export function messagesOf(count: number, from: number, to: number, dice: Dice, processNodeId?: string): FlujoChatMessage[] {
  const messages: FlujoChatMessage[] = [];
  const step = (to - from) / Math.max(1, count - 1);
  const add = (message: MessageBody) => {
    messages.push({ ...message, id: uuid(dice), timestamp: Math.round(from + step * messages.length) });
  };
  while (messages.length < count) {
    add({ role: 'user', content: sentencesOf(dice.between(1, 3), dice) });
    const calls = dice.below(3) === 0 ? toolCallsOf(dice, dice.between(1, 4)) : [];
    if (calls.length && messages.length + calls.length + 2 <= count) {
      add({ role: 'assistant', content: null, tool_calls: calls, mcpToolCalls: wherefrom(calls), processNodeId });
      for (const call of calls) {
        add({ role: 'tool', tool_call_id: call.id, content: dice.below(8) === 0 ? 'Error: the file is not there.' : answerOf(dice), processNodeId });
      }
    }
    if (messages.length < count) add({ role: 'assistant', content: answerOf(dice), processNodeId });
  }
  return messages;
}

type Ending = (state: SharedState, dice: Dice) => Partial<SharedState>;

const recoveryOf = (state: SharedState, classification: RecoveryClassification, more: Partial<RecoveryRecord> = {}): RecoveryRecord => ({
  version: 1, runId: state.trackingInfo.executionId, attemptId: state.trackingInfo.executionId, attempt: 1, classification,
  startedAt: state.createdAt, updatedAt: state.updatedAt, ...more,
});

const failed = (state: SharedState, message: string, manualActionRequired: boolean): Partial<SharedState> => ({
  status: 'error',
  lastError: { message, code: 'provider_error' },
  lastResponse: { success: false, error: message },
  recovery: recoveryOf(state, 'permanent_failure', {
    failure: { category: 'provider_failure', message, retryable: false }, terminalAt: state.updatedAt, manualActionRequired,
  }),
});

const waitsForApproval: Ending = (state, dice) => {
  const calls = toolCallsOf(dice, dice.between(1, 3));
  return {
    status: 'awaiting_tool_approval', requireApproval: true, pendingToolCalls: calls, recovery: recoveryOf(state, 'paused'),
    messages: [...state.messages, {
      id: uuid(dice), timestamp: state.updatedAt, role: 'assistant', content: null, tool_calls: calls, mcpToolCalls: wherefrom(calls), processNodeId: state.currentNodeId,
    }],
  };
};

/** The chat waits with a question to a person. */
export const waitsForAnswerTo = (words: (dice: Dice) => { title: string; prompt: string; candidate: string }): Ending => (state, dice) => {
  const call: ToolCalls[number] = { id: `call_${uuid(dice).replaceAll('-', '')}`, type: 'function', function: { name: 'human_step', arguments: '{}' } };
  const task: NonNullable<SharedState['humanTask']> = {
    requestId: uuid(dice), toolCallId: call.id, nodeId: state.currentNodeId ?? 'process', mode: 'approval', ...words(dice), format: 'text', outputVariable: 'answer', onReject: 'stop', onTimeout: 'stop', digest: '',
    createdAt: new Date(state.updatedAt).toISOString(),
  };
  return {
    status: 'awaiting_tool_approval', pendingToolCalls: [call], recovery: recoveryOf(state, 'paused'),
    messages: [...state.messages, { id: uuid(dice), timestamp: state.updatedAt, role: 'assistant', content: null, tool_calls: [call], processNodeId: state.currentNodeId }],
    humanTask: { ...task, digest: humanTaskDigest(task) },
  };
};

const waitsForAnswer = waitsForAnswerTo(dice => ({ title: 'Please check', prompt: sentencesOf(2, dice), candidate: answerOf(dice) }));

const asking: Ending[] = [waitsForApproval, waitsForAnswer];

/** Every way a chat can stand that is not plainly "done". */
const endings: Ending[] = [
  ...asking,
  state => failed(state, 'The AI service refused the key (401).', true),
  state => failed(state, 'The AI service did not answer. '.repeat(12).trim(), false),
  state => ({ status: 'error', isCancelled: true, recovery: recoveryOf(state, 'cancelled', { terminalAt: state.updatedAt }) }),
  state => ({ status: 'running', recovery: recoveryOf(state, 'running') }),
  state => ({ status: 'capped', capped: true, cappedReason: 'maxTurns', recovery: recoveryOf(state, 'capped', { terminalAt: state.updatedAt }) }),
  state => ({ status: 'paused_debug', debugMode: true, recovery: recoveryOf(state, 'paused') }),
];

/** What goes wrong while nobody looks: three automations that fail every time, and a few chats. */
const NIGHT: Array<{ automation?: number; error?: NonNullable<SharedState['lastError']> }> = [
  { automation: 0, error: { message: 'Server broken-3 not found', code: 'static_mcp_service_error', app: { kind: 'app-silent', app: 'broken-3' } } },
  { automation: 1, error: { message: 'Insufficient credits', httpStatus: 402, provider: 'openrouter', errorClass: 'provider' } },
  { automation: 0, error: { message: 'MCP error -32001: Request timed out', code: 'static_mcp_timeout', app: { kind: 'app-silent', app: 'broken-3' }, errorClass: 'timeout' } },
  { automation: 2 },
  { error: { message: 'fetch failed', errorClass: 'network' } },
];

export const LONGEST_CHAT_WORDS = { first: 'This is the very first message.', once: 'Zebrafinkenfutter' };

const SOURCES = ['chat', 'api', 'schedule', 'meeting', 'trigger', 'mcp'] as const;

export interface ChatPlan {
  size: Size;
  seed: number;
  /** The newest moment of the data. */
  today: number;
  agents: Flow[];
  projects: string[];
  automations: PlannedExecution[];
}

/** Runs `make` for every index, many at once: each chat is its own file. */
async function forEach(count: number, make: (index: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: 16 }, async () => { while (next < count) await make(next++); }));
}

export class ChatSeeder {
  constructor(private readonly plan: ChatPlan) {}

  private stateOf(id: string, title: string, dice: Dice, updatedAt: number, messageCount: number): SharedState {
    const agent = dice.oneOf(this.plan.agents);
    const node = agent.nodes.find(each => each.type === 'process')?.id;
    const createdAt = updatedAt - Math.round((messageCount + 1) * MINUTE * (0.2 + dice.roll()));
    const messages = messagesOf(messageCount, createdAt, updatedAt, dice, node);
    return {
      trackingInfo: { executionId: uuid(dice), startTime: createdAt, nodeExecutionTracker: [] },
      conversationId: id, title, createdAt, updatedAt, messages, currentNodeId: node, status: 'completed', source: 'chat', variables: {},
      flowId: agent.id, flowSnapshot: agent, statisticsFlowName: agent.name,
      lastUserMessageAt: messages.findLast(message => message.role === 'user')?.timestamp,
    };
  }

  private async save(state: SharedState, dice: Dice): Promise<void> {
    await atMoment(state.updatedAt, dice, async () => {
      await withRightAtRest([state], async () => {
        await appendAsOne(state, eventsOfShownMessages(state.messages));
        await persistConversationState(`conversations/${state.conversationId}` as StorageKey, state);
      });
      const { humanTask } = state;
      if (humanTask) {
        await putHumanTaskEntry({
          requestId: humanTask.requestId, conversationId: state.conversationId!, flowId: state.flowId, nodeId: humanTask.nodeId, title: humanTask.title,
          mode: humanTask.mode, createdAt: humanTask.createdAt, expiresAt: humanTask.expiresAt, status: 'waiting',
        });
      }
    });
  }

  /** One chat; `change` turns the plain one into a special one. */
  async chat(name: string, title: string | undefined, updatedAt: number, messageCount: number, change?: Ending): Promise<string> {
    const dice = new Dice(this.plan.seed, 'chat', name);
    const id = uuid(dice);
    const state = this.stateOf(id, title ?? nameOf(dice.between(9, 99), dice), dice, updatedAt, messageCount);
    Object.assign(state, change?.(state, dice));
    if (this.plan.projects.length && dice.below(3) === 0) {
      const project = dice.oneOf(this.plan.projects);
      await writeChatProjectRecord(id, { project, path: project });
    }
    await this.save(state, dice);
    return id;
  }

  private longest(messageCount: number): Promise<string> {
    return this.chat('longest', `A chat with ${messageCount} messages`, this.plan.today - 5 * MINUTE, messageCount, (state, dice) => {
      const questions = state.messages.filter(message => message.role === 'user');
      const said = new Map([[questions[0].id, LONGEST_CHAT_WORDS.first], [questions[Math.floor(questions.length / 2)].id, `${sentencesOf(1, dice)} ${LONGEST_CHAT_WORDS.once}`]]);
      return { messages: state.messages.map((message): FlujoChatMessage => (said.has(message.id) ? { ...message, role: 'user', content: said.get(message.id)! } : message)) };
    });
  }

  private async special(): Promise<Record<string, string>> {
    const { size, today } = this.plan;
    return {
      longest: await this.longest(size.longestChat),
      biggestAnswer: await this.chat('biggest-answer', 'A chat with one enormous answer', today - 8 * MINUTE, 2, (state, dice) => ({
        messages: [state.messages[0], { ...state.messages[1], role: 'assistant', content: longAnswerOf(size.biggestAnswer, dice) }],
      })),
      pictures: await this.chat('pictures', `A chat with ${size.pictures} pictures`, today - 12 * MINUTE, size.pictures * 2, (state, dice) => ({
        messages: state.messages.map(({ id, timestamp }, index): FlujoChatMessage => (index % 2
          ? { id, timestamp, role: 'assistant', content: sentencesOf(2, dice) }
          : { id, timestamp, role: 'user', content: [{ type: 'text', text: sentencesOf(1, dice) }, { type: 'image_url', image_url: { url: pictureOf(dice) } }] })),
      })),
    };
  }

  /** A chat, its helpers, and the helpers of a helper. */
  private async family(index: number): Promise<void> {
    const dice = new Dice(this.plan.seed, 'family', index);
    const updatedAt = this.plan.today - 20 * MINUTE - index * 7 * 60 * MINUTE;
    const root = await this.chat(`family-${index}`, `${nameOf(index, dice)} · with helpers`, updatedAt, dice.between(4, 16));
    const helper = (name: string, parent: string, change?: Ending) => this.chat(`family-${index}-${name}`, `Helper ${name}: ${nameOf(99, dice)}`, updatedAt, dice.between(2, 9),
      (state, own) => ({ ...change?.(state, own), source: 'subflow', parentConversationId: parent, rootConversationId: root }));
    const first = await helper('1', root);
    await helper('2', root, index % 5 === 1 ? waitsForApproval : index % 5 === 2 ? endings[3] : undefined);
    const below = await helper('1.1', first);
    await helper('1.2', first);
    await helper('1.1.1', below);
  }

  /** The newest failure is one of a chat, so that Start has both kinds. */
  private async night(): Promise<string[]> {
    const { size, today, automations } = this.plan;
    return Promise.all(Array.from({ length: size.failedOverNight }, (_, index) => {
      const { automation, error } = NIGHT[(NIGHT.length - 1 + index) % NIGHT.length];
      return this.chat(`night-${index}`, undefined, today - 10 * MINUTE - Math.round(index * 9 * 60 * MINUTE / size.failedOverNight), 2, state => ({
        status: 'error', source: 'chat',
        ...(automation === undefined ? {} : {
          source: 'schedule', plannedExecutionId: automations[automation].id, statisticsPlannedExecutionName: automations[automation].name,
        }),
        lastError: error, lastResponse: { success: false, error: error?.message ?? 'Execution was interrupted before it reached a terminal boundary.' },
        recovery: recoveryOf(state, error ? 'retryable_failure' : 'interrupted', { terminalAt: state.updatedAt }),
      }));
    }));
  }

  /** Every chat but those of meetings and those that work right now. Returns the ids of the special ones by their name. */
  async all(): Promise<Record<string, string>> {
    const { size, seed, today } = this.plan;
    const special = await this.special();
    await forEach(size.chatsWithHelpers, index => this.family(index));

    const failedNow = await this.night();
    const plain = size.chats - size.chatsWithHelpers - Object.keys(special).length - failedNow.length;
    const ids: string[] = Array.from({ length: plain });
    await forEach(plain, async index => {
      const dice = new Dice(seed, 'plain', index);
      const age = index < 40 ? index * 45 * MINUTE : 30 * 60 * MINUTE + (index / plain) ** 2 * 364 * DAY;
      const ending = index < endings.length ? endings[index]
        : index < endings.length + size.chatsThatNeedYou - asking.length ? asking[index % asking.length]
          : dice.below(12) === 0 ? endings[dice.between(asking.length, endings.length - 1)] : undefined;
      ids[index] = await this.chat(`plain-${index}`, nameOf(index, dice), today - 15 * MINUTE - Math.round(age), dice.between(2, dice.below(20) === 0 ? 300 : 24), (state, own) => ({
        ...ending?.(state, own),
        source: SOURCES[index % 3 === 0 ? (index / 3) % SOURCES.length : 0],
      }));
    });

    const settled = ids.slice(endings.length + size.chatsThatNeedYou);
    const every = (step: number, marks: Parameters<typeof changeConversationMarks>[0][number]['marks']) => settled
      .filter((_, index) => index % step === 1).map(id => ({ id, marks }));
    await changeConversationMarks([
      ...ids.map(id => ({ id, marks: { seenAt: today } })),
      ...failedNow.map(id => ({ id, marks: { seenAt: 0 } })),
      ...every(9, { seenAt: 0 }),
      ...every(10, { archivedAt: today - DAY }),
      ...settled.filter((_, index) => index % 400 === 2 || index === 3).map(id => ({ id, marks: { pinned: true } })),
    ]);
    await deleteConversations(settled.filter((_, index) => index % 50 === 4), 'never', 'helpers-too');
    return special;
  }
}
