import { contentOf, withWord } from '@/frontend/chat/store/chatWords';
import { joinBeside } from '@/frontend/chat/store/messagePages';
import type { ChatContent } from '@/frontend/chat/store/state';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { answersOf, canFold, stepsOf, turnsOf } from '@/frontend/chat/talk/turns';
import type { TalkPart, TalkTurn } from '@/frontend/chat/talk/types';
import { CallStopped, stoppedCallText } from '@/shared/utils/stoppedCall';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatRun, ChatSnapshot, Matter } from '@/shared/types/chatPage';
import { DECLINED_QUESTION_REPLY, LATE_QUESTION_REPLY, NEW_MESSAGE_REPLY, UNATTENDED_QUESTION_REPLY } from '@/shared/questionTool';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { turnsCutBy } from '@/shared/utils/talkTurns';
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
      results('5', 'b', '{"error":null,"text":"fine"}'),
      calls('6', 'c'), results('7', 'c', `Error: ${stoppedCallText('run', new CallStopped('person'), 'second 0')}`),
      calls('8', 'd'), results('9', 'd', JSON.stringify({ ok: false, error: stoppedCallText('run_tool_script', undefined) })), calls('10', 'e'),
    ];
    const ended = ['failed', 'done', 'stopped', 'stopped'];
    expect(stepsOf(turnsIn(messages)[0]).map(step => step.state)).toEqual([...ended, 'stopped']);
    expect(stepsOf(turnsIn(messages, run())[0]).map(step => step.state)).toEqual([...ended, 'working']);
    expect(stepsOf(turnsIn(messages, { ...run(), waitsFor: 'test' })[0]).map(step => step.state)).toEqual([...ended, 'paused']);
  });

  it('says that a step failed when the server says so or the saved result does, also in the next picture', () => {
    const messages = [asks('1'), calls('2', 'a'), results('3', 'a', 'No such file'), calls('4', 'b'), results('5', 'b', 'Error: no such file')];
    const failed = { id: 'a', toolName: 'read_file', startedAt: 2000, endedAt: 3000, state: 'failed' as const };
    expect(stepsOf(turnsIn(messages, run([failed]))[0]).map(step => step.state)).toEqual(['failed', 'failed']);
    expect(stepsOf(turnsIn(messages)[0]).map(step => step.state)).toEqual(['done', 'failed']);
    const marked = [asks('1'), calls('2', 'a'), results('3', 'a', 'No such file', { toolFailed: true })];
    expect(stepsOf(turnsIn(marked)[0]).map(step => step.state)).toEqual(['failed']);
    const fine = [asks('1'), calls('2', 'a'), results('3', 'a', '{"error":false}'), calls('4', 'b'), results('5', 'b', '{"error":""}')];
    expect(stepsOf(turnsIn(fine)[0]).map(step => step.state)).toEqual(['done', 'done']);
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

  it('opens no window of the app for files in an older chat, since the changed files stand there', () => {
    const [turn] = turnsIn([
      asks('1'), calls('2', 'a', 'write_file'), results('3', 'a', 'ok', { ui: { uri: 'ui://devcanvas/diff', serverName: 'filesystem' } }), answers('4', 'Done'),
    ]);
    expect(turn.parts.filter(part => part.kind === 'slot')).toEqual([]);
  });

  it('leaves nothing of a workflow the person did not allow but their no', () => {
    const [turn] = turnsIn([asks('1'), calls('2', 'w', 'run_workflow'), results('3', 'w', 'tool denied'), answers('4')]);
    expect(turn.parts.map(part => part.kind === 'slot' ? part.slot.kind : part.kind)).toEqual(['answered', 'text']);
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
    expect(kindOf(NEW_MESSAGE_REPLY)).toBe('no-answer');
    expect(kindOf(`${UNATTENDED_QUESTION_REPLY} Report it.`)).toBe('nobody');
    expect(kindOf(JSON.stringify({ error: LATE_QUESTION_REPLY }))).toBe('too-late');
    expect(kindOf('{"error":"questions must be a list"}')).toEqual(['failed']);
    expect(kindOf('approved', HUMAN_STEP_TOOL_NAME, { title: 'Send it?' })).toBe('yes');
    expect(kindOf('{"error":"No such step"}', HUMAN_STEP_TOOL_NAME, { title: 'Send it?' })).toEqual(['failed']);
  });

  it('is only in its card while it is asked, and a step again afterwards', () => {
    const waits = [asks('1'), calls('2', 'a', 'read_file'), results('3', 'a'), calls('4', 'b', 'run_workflow')];
    const partsWith = (matters: Matter[], live: boolean) => {
      const [turn] = turnsOf(pagesOf(waits), live ? run() : undefined, turnsOf(pagesOf(waits), undefined, []), matters);
      return { steps: stepsOf(turn).map(({ id }) => id), count: turn.stepCount, slots: turn.parts.filter(({ kind }) => kind === 'slot').length };
    };
    const asked = { id: 'chat~b', kind: 'approval' } as Matter;
    for (const live of [true, false]) {
      expect(partsWith([asked], live)).toEqual({ steps: ['a'], count: 1, slots: 0 });
      expect(partsWith([], live)).toEqual({ steps: ['a', 'b'], count: 2, slots: 1 });
    }
  });

  it('does not ask any more once it is answered, also when an automation that works alone keeps the agent from reading it', () => {
    const waits = [asks('1'), calls('2', 'a', HUMAN_STEP_TOOL_NAME, { title: 'Send it?' })];
    const statesWith = (more: Partial<ChatRun>) => stepsOf(turnsIn(waits, { ...run(), ...more })[0]).map(({ state }) => state);
    expect(statesWith({ waitsFor: 'automation' })).toEqual(['done']);
    expect(statesWith({})).toEqual(['working']);
  });

  it('tells what the person typed or changed for a step that waited for them', () => {
    const saidTo = (value: unknown, fields?: object[]) => {
      const [slot] = slotsOf([
        asks('1'), calls('2', 'q', HUMAN_STEP_TOOL_NAME, { title: 'Send it?', fields }),
        results('3', 'q', JSON.stringify({ outcome: 'submitted', value })),
      ]);
      return slot.kind === 'answered' && slot.answered.said;
    };
    expect(saidTo('Dear Ben, see you on Monday.')).toEqual([{ question: 'Send it?', answer: 'Dear Ben, see you on Monday.' }]);
    expect(saidTo({ copies: 3, colours: ['red', 'blue'], urgent: false }, [{ name: 'copies', label: 'Copies' }])).toEqual([
      { question: 'Copies', answer: '3' }, { question: 'colours', answer: 'red, blue' }, { question: 'urgent', answer: false },
    ]);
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
    expect(seen([asks('1'), calls('2', 'a'), results('3', 'a'), answers('4'), calls('5', 'b', 'todo'), calls('6', 'c', 'handoff_to_finish_node')]))
      .toEqual(['4']);
  });

  it('keeps an ordinary handoff from an older chat whose result did not name the next step', () => {
    const [turn] = turnsIn([asks('1'), calls('2', 'a', 'handoff_to_review'), results('3', 'a', 'Work passed on')]);
    expect(stepsOf(turn).map(({ toolName }) => toolName)).toEqual(['handoff_to_review']);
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
      ...turn,
      parts: parts.map(part => {
        if (part.kind === 'steps') return part.steps;
        return part.kind === 'slot' && part.slot.kind === 'files' ? part.slot.files : part;
      }),
    }));
    expect(withoutIds(turns)).toEqual(withoutIds(whole));
    expect(new Set(turns.map(turn => turn.key)).size).toBe(turns.length);
  });

  it('marks where messages are missing, and never works on a turn whose end is not loaded', () => {
    const all = [asks('1'), answers('2'), asks('3'), answers('4'), asks('5'), answers('6')];
    const pages = [{ messages: all.slice(0, 2), after: '2' }, { messages: all.slice(5), before: '6' }];
    const [old, last] = turnsOf(pages, run(), []);
    expect([old.hasBegin, old.hasEnd, old.live]).toEqual([true, false, false]);
    expect([last.hasBegin, last.hasEnd, last.live, last.request]).toEqual([false, true, true, undefined]);
    expect(last.gapBefore).toEqual({ fromAbove: { side: 'after', messageId: '2' }, fromBelow: { side: 'before', messageId: '6' } });
    expect(turnsOf(pages.slice(0, 1), run(), [])[0].live).toBe(false);
  });

  it('is one turn also when the middle of its work is not loaded, and counts all of it', () => {
    const file = { path: 'b.ts', status: 'M' };
    const all = [
      asks('1'), calls('2', 'a'), results('3', 'a'), calls('4', 'b'), results('5', 'b', 'ok', { changedFiles: [file] }),
      calls('6', 'c'), results('7', 'c'), answers('8'),
    ];
    const cut = (from: number, to: number) => ({
      messages: all.slice(from, to),
      ...(from ? { before: all[from].id } : {}), ...(to < 8 ? { after: all[to - 1].id } : {}),
      ...turnsCutBy(index => all[index], 8, from, to),
    });
    const [whole] = turnsIn(all);
    const facts = ({ stepCount, files, isCounted, startedAt, endedAt }: TalkTurn) => ({ stepCount, files, isCounted, startedAt, endedAt });

    const [end] = turnsOf([cut(5, 8)], undefined, []);
    expect(facts(end)).toEqual(facts(whole));
    expect(end.gapBefore).toEqual({ fromBelow: { side: 'around', messageId: '1' } });

    const both = turnsOf([cut(0, 2), cut(5, 8)], undefined, [end]);
    expect(both.map(({ key, hasBegin, hasEnd }) => [key, hasBegin, hasEnd])).toEqual([[end.key, true, true]]);
    expect(facts(both[0])).toEqual(facts(whole));
    expect(both[0].parts.flatMap(part => part.kind === 'steps' ? part.gaps : [])).toEqual([{
      at: 1, steps: 1, fromAbove: { side: 'after', messageId: '2' }, fromBelow: { side: 'before', messageId: '6' }, beside: [['1', '2'], ['6', '8']],
    }]);
    expect(turnsOf([cut(0, 2)], undefined, [])[0].gapAfter).toEqual({ fromAbove: { side: 'around', messageId: '8' } });
  });

  it('knows who writes also where the answer that says it is not loaded', () => {
    const by = { kind: 'agent' as const, id: 'crew', name: 'Crew', steps: { one: 'Writer', two: 'Process Node' }, ais: [], apps: [], level: 'never' as const };
    const all = [
      asks('1'), { ...calls('2', 'a'), answeredBy: by }, results('3', 'a'),
      answers('4', 'Draft', { processNodeId: 'one' }), answers('5', 'Checked', { processNodeId: 'two' }), answers('6', 'Done', { processNodeId: 'one' }),
    ];
    const end = { messages: all.slice(3), before: '4', ...turnsCutBy(index => all[index], 6, 3, 6) };
    const namesIn = (...pages: Parameters<typeof turnsOf>[0]) =>
      turnsOf(pages, undefined, []).flatMap(({ parts }) => parts.flatMap(part => part.kind === 'text' ? [part.by] : []));
    expect(namesIn(end)).toEqual(['Writer', 'Crew', 'Writer']);
    expect(namesIn({ messages: all.slice(0, 1), after: '1' }, end)).toEqual(['Writer', 'Crew', 'Writer']);
  });

  it('adds up what the AI used for a turn, also for what is not loaded, and says nothing when nobody counted it', () => {
    const used = (message: FlujoChatMessage, tokens: number, known = 0) =>
      ({ ...message, usage: { promptTokens: tokens - 10, completionTokens: 10, totalTokens: tokens, cacheReadTokens: known } }) as FlujoChatMessage;
    const tokensOf = (...pages: Parameters<typeof turnsOf>[0]) => turnsOf(pages, undefined, []).map(({ tokens }) => tokens);
    expect(tokensOf({ messages: [asks('1'), used(calls('2', 'a'), 100), results('3', 'a'), used(answers('4'), 250, 50), asks('5')] })).toEqual([300, 0]);
    const older = { messages: [asks('1'), used(answers('2'), 100)], after: '2' };
    const newer = (begin: object) => ({ messages: [used(answers('9'), 30)], before: '9', begin: { id: '1', at: 1000, steps: 0, files: [], ...begin } });
    expect(tokensOf(older, newer({ tokens: 700 }))).toEqual([730]);
    expect(tokensOf(older, newer({}))).toEqual([undefined]);
  });

  it('takes an answered question out of the steps, also when its result stands behind missing messages', () => {
    const both = {
      ...answers('2', ''),
      tool_calls: [calls('2', 'q', 'question', { question: 'Which?' }), calls('2', 'a')]
        .flatMap(message => message.role === 'assistant' ? message.tool_calls ?? [] : []),
    } as FlujoChatMessage;
    const begin = { id: '1', at: 1000, steps: 6, files: [] };
    const [turn] = turnsOf([
      { messages: [asks('1'), both], after: '2' },
      { messages: [results('7', 'q', 'User has answered your questions: "Which?" = "A".'), calls('8', 'b'), results('9', 'b')], before: '7', begin },
    ], undefined, []);
    const [steps, answered] = turn.parts;
    expect(steps).toMatchObject({ steps: [{ id: 'a' }], gaps: [{ at: 1, steps: 4 }] });
    expect(answered).toMatchObject({ slot: { kind: 'answered', answered: { kind: 'answer' } } });
    expect(turn.stepCount).toBe(6);
  });

  it('shows the to-do list only when no later one can be missing', () => {
    const list = [asks('1'), calls('2', 't', 'TodoWrite', { todos: [{ content: 'Write', status: 'in_progress' }] }), results('3', 't')];
    const begin = { id: '1', at: 1000, steps: 6, files: [] };
    const kinds = (pages: Parameters<typeof turnsOf>[0]) =>
      turnsOf(pages, undefined, [])[0].parts.flatMap(part => part.kind === 'slot' ? [part.slot.kind] : []);
    expect(kinds([{ messages: list }])).toEqual(['checklist']);
    expect(kinds([{ messages: list, after: '3' }])).toEqual([]);
    expect(kinds([{ messages: list, after: '3' }, { messages: [answers('9')], before: '9', begin }])).toEqual([]);
  });

  it('does not take steps of the run for new ones when their messages are not loaded', () => {
    const begin = { id: '1', at: 1000, steps: 5, files: [] };
    const step = (id: string, startedAt: number) => ({ id, toolName: 'bash', startedAt, state: 'working' as const });
    const [turn] = turnsOf([{ messages: [calls('12', 'f')], before: '12', begin }], run([step('b', 4000), step('f', 12_000), step('g', 13_000)]), []);
    expect(stepsOf(turn).map(({ id }) => id)).toEqual(['f', 'g']);
    expect(turn.stepCount).toBe(7);
  });

  it('keeps every step that did not change, so that thousands of them are not painted again for one more', () => {
    const work = [asks('1'), ...Array.from({ length: 50 }, (_, at) => [
      calls(`${2 * at + 2}`, `a${at}`, at % 9 ? 'read_file' : 'call_subflow_tester'),
      results(`${2 * at + 3}`, `a${at}`, JSON.stringify({ lanes: [{ conversationId: `h${at}` }] })),
    ]).flat()];
    const first = turnsOf(pagesOf(work), run(), []);
    const next = turnsOf(pagesOf([...work, calls('200', 'new')]), run(), first);
    const steps = stepsOf(first[0]);
    expect(stepsOf(next[0]).slice(0, steps.length).every((step, at) => step === steps[at])).toBe(true);
    expect(stepsOf(next[0])).toHaveLength(51);
  });

  it('leaves out what helpers and the system said', () => {
    const said = { ...says('user', '4', 'x'), role: 'system' } as FlujoChatMessage;
    expect(turnsIn([asks('1'), answers('2', 'inside', { depth: 1 }), says('user', '3', 'x', { depth: 1 }), said])[0].parts).toEqual([]);
  });
});
