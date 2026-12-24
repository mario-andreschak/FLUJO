import { contentOf, withWord } from '@/frontend/chat/store/chatWords';
import { joinBeside } from '@/frontend/chat/store/messagePages';
import type { ChatContent } from '@/frontend/chat/store/state';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { answersOf, canFold, stepsOf, turnsOf } from '@/frontend/chat/talk/turns';
import type { TalkPart, TalkTurn } from '@/frontend/chat/talk/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, ChatSnapshot } from '@/shared/types/chatPage';
import { DECLINED_QUESTION_REPLY, LATE_QUESTION_REPLY, UNATTENDED_QUESTION_REPLY } from '@/shared/questionTool';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { HUMAN_STEP_TOOL_NAME } from '@/utils/shared/humanStep';
import { answers, asks, calls, pagesOf, results, says } from './talkFixtures';

const turnsIn = (messages: FlujoChatMessage[], run?: ChatRun) => turnsOf(pagesOf(messages), run, []);
const kindsOf = (turn: TalkTurn) => turn.parts.map(part => part.kind === 'steps' ? part.steps.length : part.kind);
const run = (steps: ChatRun['steps'] = []): ChatRun => ({ id: 'run-1', startedAt: 0, steps });

describe('turnsOf', () => {
  it('puts what was said and done in the order it happened, turn by turn', () => {
    const [first, second] = turnsIn([
      asks('1'), answers('2', 'I look.'), calls('3', 'a'), results('4', 'a'), calls('5', 'b'), results('6', 'b'),
      answers('7', 'Now I change it.'), calls('8', 'c'), results('9', 'c'), answers('10'),
      asks('11'), answers('12'),
    ]);
    expect(first.request?.id).toBe('1');
    expect(kindsOf(first)).toEqual(['text', 2, 'text', 1, 'text']);
    expect(stepsOf(first).map(({ state, startedAt, endedAt }) => [state, startedAt, endedAt]))
      .toEqual([['done', 3000, 4000], ['done', 5000, 6000], ['done', 8000, 9000]]);
    expect([first.startedAt, first.endedAt]).toEqual([1000, 10_000]);
    expect(kindsOf(second)).toEqual(['text']);
  });

  it('lets other agents, goals and automations start a turn, but not when they speak into the work', () => {
    const turns = turnsIn([
      asks('1'), calls('2', 'a'),
      asks('3', 'Hint', { flujoNotice: 'repeat_hint', injected: true }),
      asks('4', 'By the way', { agentMessage: { senderConversationId: 'x', recipientConversationId: 'y', kind: 'message' }, injected: true }),
      results('5', 'a'), answers('6'),
      asks('7', 'Go on', { goalTurn: { goalId: 'g', round: 2 } }), answers('8'),
      asks('9', 'Stop that', { injected: true }), answers('10'),
    ]);
    expect(turns.map(turn => turn.request?.id)).toEqual(['1', '7', '9']);
    expect(kindsOf(turns[0])).toEqual([1, 'note', 'note', 'text']);
  });

  it('knows which steps failed, which were stopped and which go on', () => {
    const messages = [
      asks('1'), calls('2', 'a'), results('3', 'a', '{"error":"no such file"}'), calls('4', 'b'),
      results('5', 'b', '{"error":null,"text":"fine"}'), calls('6', 'c'),
    ];
    expect(stepsOf(turnsIn(messages)[0]).map(step => step.state)).toEqual(['failed', 'done', 'stopped']);
    expect(stepsOf(turnsIn(messages, run())[0]).map(step => step.state)).toEqual(['failed', 'done', 'working']);
  });

  it('pairs results with their calls when a chat repeats an id', () => {
    const steps = stepsOf(turnsIn([
      asks('1'), calls('2', 'a'), results('3', 'a', 'one'), calls('4', 'a'), results('5', 'a', 'two'),
    ])[0]);
    expect(steps.map(step => step.result?.content)).toEqual(['one', 'two']);
    expect(new Set(steps.map(step => step.id)).size).toBe(2);
  });

  it('shows the steps of the run that are not messages yet, once each and only in the turn they belong to', () => {
    const messages = [asks('1'), calls('2', 'a'), results('3', 'a'), answers('4'), asks('5'), calls('6', 'b')];
    const step = (id: string, startedAt: number) => ({ id, toolName: 'bash', startedAt, state: 'working' as const });
    const [first, last] = turnsIn(messages, run([step('a', 2000), step('b', 6000), step('c', 7000)]));
    expect(stepsOf(first).map(({ id }) => id)).toEqual(['a']);
    expect(stepsOf(last).map(({ id }) => id)).toEqual(['b', 'c']);
  });

  it('puts a helper into the step that asked it, while it works and afterwards', () => {
    const asked = [asks('1'), calls('2', 'a', 'call_subflow_tester', {})];
    const lane = { id: 'lane:0', toolName: 'subflow', startedAt: 2500, state: 'working' as const, helperChat: 'h', helperName: 'Tester' };
    const working = stepsOf(turnsIn(asked, run([{ id: 'a', toolName: 'call_subflow_tester', startedAt: 2000, state: 'working' }, lane]))[0]);
    const lanes = JSON.stringify({ lanes: [{ conversationId: 'h', laneTitle: 'Tester' }] });
    const finished = stepsOf(turnsIn([...asked, results('3', 'a', lanes)])[0]);
    for (const steps of [working, finished]) {
      expect(steps.map(step => step.helpers)).toEqual([[{ chat: 'h', name: 'Tester' }]]);
    }
    const alone = stepsOf(turnsIn([asks('1'), answers('2', 'Found', {
      subflowResult: { subflowId: 's', subflowName: 'Reader', laneIndex: 0, laneCount: 1, status: 'completed', conversationId: 'r' },
    })])[0]);
    expect(alone.map(step => step.helpers)).toEqual([[{ chat: 'r', name: 'Reader' }]]);
  });

  it('leaves places for the cards: files at the end, a workflow and the newest view of an app where they happened', () => {
    const view = { ui: { uri: 'ui://map', serverName: 'maps' } };
    const [turn] = turnsIn([
      asks('1'), calls('2', 'a', 'show_map'), results('3', 'a', 'ok', view), calls('4', 'b', 'show_map'), results('5', 'b', 'ok', view),
      calls('6', 'c', 'run_workflow'), results('7', 'c'),
      answers('8', 'Done', { changedFiles: [{ path: 'a.ts', status: 'M' }, { path: 'b.ts', status: 'A' }] }),
    ]);
    const slots = turn.parts.flatMap(part => part.kind === 'slot' ? [part.slot] : []);
    expect(slots.map(slot => slot.kind)).toEqual(['app', 'workflow', 'files']);
    expect(slots[0].kind === 'app' && slots[0].message.id).toBe('5');
    expect(slots[2].kind === 'files' && slots[2].files).toHaveLength(2);
  });

  it('turns a no of the person, a team, a to-do list, a summary and a new setup into cards', () => {
    const [before, turn] = turnsIn([
      answers('1', `${COMPACTION_SUMMARY_MARKER} The shop`),
      asks('2'), calls('3', 'no', 'bash__run', { command: 'x' }), results('4', 'no', 'tool denied'),
      calls('5', 'plan', 'update_plan', { plan: [{ step: 'Look', status: 'completed' }, { step: 'Build', status: 'pending' }] }),
      results('6', 'plan'), calls('7', 'team', 'team_start'), results('8', 'team', '{"teamId":"t-1"}'),
      answers('9'), { ...says('user', '10', ''), role: 'system', setupChange: { folder: null } } as FlujoChatMessage,
    ]);
    const slotsOf = ({ parts }: TalkTurn) => parts.flatMap(part => part.kind === 'slot' ? [part.slot] : []);
    expect(slotsOf(before).map(({ kind }) => kind)).toEqual(['summary']);
    expect(slotsOf(turn).map(({ kind }) => kind)).toEqual(['answered', 'team', 'checklist', 'setup']);
    expect(stepsOf(turn).map(({ id }) => id)).toEqual(['plan', 'team']);
    expect(slotsOf(turn)).toContainEqual(expect.objectContaining({ kind: 'team', teamId: 't-1' }));
    expect(slotsOf(turn)).toContainEqual(expect.objectContaining({
      items: [{ text: 'Look', state: 'done' }, { text: 'Build', state: 'open' }],
    }));
  });
});

describe('what the person decided', () => {
  const asked = { questions: [{ prompt: 'Which?', options: ['A'] }] };
  const slotsOf = (messages: FlujoChatMessage[], live = false) =>
    turnsOf(pagesOf(messages), live ? run() : undefined, [])[0].parts.flatMap(part => part.kind === 'slot' ? [part.slot] : []);
  const kindOf = (result: string, name = 'question', args: object = asked, facts = {}) => {
    const messages = [asks('1'), calls('2', 'q', name, args), results('3', 'q', result, facts)];
    const [slot] = slotsOf(messages);
    return slot?.kind === 'answered' ? slot.answered.kind : stepsOf(turnsIn(messages)[0]).map(({ state }) => state);
  };

  it('is told by what the tool says, and nothing else is taken for a decision', () => {
    expect(kindOf('User has answered your questions: "Which?" = "A".')).toBe('answer');
    expect(kindOf(DECLINED_QUESTION_REPLY)).toBe('no-answer');
    expect(kindOf(`${UNATTENDED_QUESTION_REPLY} Report it.`)).toBe('nobody');
    expect(kindOf(JSON.stringify({ error: LATE_QUESTION_REPLY }))).toBe('too-late');
    expect(kindOf('{"error":"questions must be a list"}')).toEqual(['failed']);
    expect(kindOf('approved', HUMAN_STEP_TOOL_NAME, { title: 'Send it?' })).toBe('yes');
    expect(kindOf('{"error":"No such step"}', HUMAN_STEP_TOOL_NAME, { title: 'Send it?' })).toEqual(['failed']);
  });

  it('leaves the view of an app where it is when the app is used again', () => {
    const shows = (id: string, call: string) => results(id, call, 'map', { ui: { serverName: 'maps', uri: 'ui://map' } });
    const parts = turnsIn([
      asks('1'), calls('2', 'a', 'maps__show'), shows('3', 'a'), answers('4', 'Paris'), calls('5', 'b', 'maps__show'), shows('6', 'b'),
    ])[0].parts;
    expect(parts.map(({ kind }) => kind)).toEqual(['steps', 'slot', 'text', 'steps']);
    expect(parts[1].kind === 'slot' && parts[1].slot.kind === 'app' && parts[1].slot.message.id).toBe('6');
  });

  it('shows nothing as in progress once the work is over', () => {
    const list = [asks('1'), calls('2', 't', 'TodoWrite', { todos: [{ content: 'Write', status: 'in_progress' }] }), results('3', 't')];
    const stateIn = (live: boolean) => slotsOf(list, live).flatMap(slot => slot.kind === 'checklist' ? slot.items.map(({ state }) => state) : []);
    expect([stateIn(true), stateIn(false)]).toEqual([['now'], ['open']]);
  });
});

describe('what stays to be seen when the work is folded', () => {
  const seen = (messages: FlujoChatMessage[]) => {
    const [{ parts }] = turnsIn(messages);
    const shown = answersOf(parts);
    return parts.filter((part: TalkPart) => shown.has(part.id) || !canFold(part)).map(part => part.id);
  };

  it('is what the agent said after its last step', () => {
    expect(seen([asks('1'), answers('2', 'I look.'), calls('3', 'a'), results('4', 'a'), answers('5'), answers('6', 'And more')]))
      .toEqual(['5', '6']);
  });

  it('is the answer also when the agent only put its things away afterwards', () => {
    expect(seen([asks('1'), calls('2', 'a'), results('3', 'a'), answers('4'), calls('5', 'b', 'todo'), calls('6', 'c', 'handoff_to_finish')]))
      .toEqual(['4']);
  });

  it('is the last thing it said when it was stopped at work, and every picture', () => {
    expect(seen([
      asks('1'), answers('2', 'A picture', { media: [{ type: 'image', url: '/a.png' }] }), calls('3', 'a'), results('4', 'a'),
      answers('5', 'I try.'), calls('6', 'b'),
    ])).toEqual(['2', '5']);
  });
});

/** The same numbers every time. */
function dice(seed: number) {
  let state = seed;
  return (sides: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(state / 65_536) % sides;
  };
}

function story(seed: number): Array<Record<string, unknown>> {
  const roll = dice(seed);
  const events: Array<Record<string, unknown>> = [];
  let count = 0;
  const id = () => String(count += 1);
  const place = (message: FlujoChatMessage) => events.push({ type: 'message', message });
  for (let turn = 0; turn < 4; turn += 1) {
    place(asks(id(), 'Do it', roll(4) === 0 ? { goalTurn: { goalId: 'g', round: turn } } : {}));
    events.push({ type: 'run:start', flowId: 'f' });
    for (let left = roll(6); left > 0; left -= 1) {
      const kind = roll(5);
      if (kind === 0) {
        const answer = answers(id(), 'I look at it. Then I go on.');
        events.push({ type: 'model:delta', messageId: answer.id, delta: 'I look' });
        place(answer);
      } else if (kind === 1) place(asks(id(), 'Hint', { flujoNotice: 'repeat_hint', injected: true }));
      else {
        const call = `call-${roll(6) === 0 ? 'again' : count}`;
        const helps = kind === 2;
        const name = helps ? 'call_subflow_tester' : 'read_file';
        place(calls(id(), call, name));
        events.push({ type: 'tool:call', toolCallId: call, name, args: '{"path":"a.ts"}' });
        const lane = { depth: 1, subflowId: 's', laneRun: call, laneIndex: 0, laneConversationId: `${call}-chat`, laneTitle: 'Tester' };
        if (helps) events.push({ type: 'subflow:start', ...lane }, { type: 'subflow:done', status: 'completed', ...lane });
        events.push({ type: 'tool:result', toolCallId: call, name });
        const lanes = JSON.stringify({ lanes: [{ conversationId: `${call}-chat`, laneTitle: 'Tester' }] });
        place(results(id(), call, helps ? lanes : 'ok', roll(3) ? {} : { changedFiles: [{ path: 'a.ts', status: 'M' }] }));
      }
    }
    if (roll(5)) place(answers(id()));
    events.push({ type: 'run:done', status: 'completed' });
  }
  return events;
}

const emptyChat = {
  messages: [], at: { list: 0, matters: 0, chat: 0 }, outbox: [], matters: [],
} as Partial<ChatSnapshot> as ChatSnapshot;

function tell(chat: ChatContent, facts: Record<string, unknown>, seq: number): ChatContent {
  const timestamp = (facts.message as FlujoChatMessage | undefined)?.timestamp ?? 0;
  const event = { conversationId: 'c', seq, timestamp, ...facts } as ExecutionEvent;
  return withWord(chat, { type: 'chat', data: { from: seq - 1, event } });
}

describe('turns while the chat goes on', () => {
  it.each(Array.from({ length: 40 }, (_, seed) => seed + 1))('are the same in the end as from the finished chat (%i)', seed => {
    let chat = contentOf(emptyChat, undefined);
    let turns: TalkTurn[] = [];
    story(seed).forEach((facts, index) => {
      chat = tell(chat, facts, index + 1);
      const before = turns;
      turns = turnsOf(chat.pages, chat.run, before);
      const untouched = before.slice(0, turns.length - 1).filter(turn => !turn.live);
      expect(turns.slice(0, untouched.length).every((turn, at) => turn === untouched[at])).toBe(true);
    });
    expect(turns).toEqual(turnsOf(chat.pages, undefined, []));
  });

  it.each(Array.from({ length: 20 }, (_, seed) => seed + 1))('are the same when older messages are loaded page by page (%i)', seed => {
    const messages = story(seed).flatMap(facts => facts.message ? [facts.message as FlujoChatMessage] : []);
    const whole = turnsOf(pagesOf(messages), undefined, []);
    const newest = messages.slice(-3);
    let pages = joinBeside([{ messages: newest, before: newest[0].id }], newest[0].id, 'before', { messages: [], before: newest[0].id });
    let turns = turnsOf(pages, undefined, []);
    for (let end = messages.length - 3; end > 0; end -= 3) {
      const older = messages.slice(Math.max(0, end - 3), end);
      pages = joinBeside(pages, messages[end].id, 'before', { messages: older, ...(end > 3 ? { before: older[0].id } : {}) });
      const before = turns;
      turns = turnsOf(pages, undefined, before);
      expect(turns.slice(-before.length).map(turn => turn.key)).toEqual(before.map(turn => turn.key));
      expect(turns.slice(1 - before.length || turns.length)).toEqual(before.slice(1));
      expect(turns.slice(1 - before.length || turns.length).every((turn, at) => turn === before[at + 1])).toBe(true);
    }
    const withoutIds = (all: TalkTurn[]) => all.map(({ key, parts, ...turn }) => ({
      ...turn, parts: parts.map(part => part.kind === 'steps' ? part.steps : part),
    }));
    expect(withoutIds(turns)).toEqual(withoutIds(whole));
    expect(new Set(turns.map(turn => turn.key)).size).toBe(turns.length);
  });

  it('marks where messages are missing, and never works on a turn whose end is not loaded', () => {
    const all = [asks('1'), answers('2'), asks('3'), answers('4'), asks('5'), answers('6')];
    const pages = [{ messages: all.slice(0, 2), after: '2' }, { messages: all.slice(5), before: '6' }];
    const [old, last] = turnsOf(pages, run(), []);
    expect([old.hasBegin, old.hasEnd, old.live]).toEqual([true, false, false]);
    expect([last.hasBegin, last.hasEnd, last.live, last.afterGap, last.request]).toEqual([false, true, true, true, undefined]);
    expect(turnsOf(pages.slice(0, 1), run(), [])[0].live).toBe(false);
  });

  it('leaves out what helpers and the system said', () => {
    expect(turnsIn([asks('1'), answers('2', 'inside', { depth: 1 }), says('user', '3', 'x', { depth: 1 })])[0].parts).toEqual([]);
  });
});
