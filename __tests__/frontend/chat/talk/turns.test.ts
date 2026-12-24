import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { splitStreamingMarkdown } from '@/frontend/chat/talk/streamingBlocks';
import { stepLineOf } from '@/frontend/chat/talk/stepLineOf';
import { pageWindowOf } from '@/frontend/chat/talk/pageWindow';
import { turnsOf } from '@/frontend/chat/talk/turns';

const at = Date.UTC(2026, 11, 22, 12);
const message = (
  id: string,
  role: 'user' | 'assistant' | 'tool',
  content: string,
  timestamp: number,
  extra: Partial<FlujoChatMessage> = {},
): FlujoChatMessage => ({ id, role, content, timestamp, ...extra } as FlujoChatMessage);

type EventInput<Event extends ExecutionEvent = ExecutionEvent> = Event extends ExecutionEvent
  ? Omit<Event, 'conversationId' | 'seq'> & { seq?: number }
  : never;

const event = (value: EventInput): ExecutionEvent => ({
  conversationId: 'chat',
  seq: value.seq ?? 1,
  ...value,
} as ExecutionEvent);

describe('turnsOf', () => {
  it('groups a request, work, answer and later typed slots into one turn', () => {
    const messages = [
      message('u1', 'user', 'Please inspect it', at),
      message('a1', 'assistant', 'I found the cause.', at + 4000, {
        changedFiles: [{ path: 'src/app.ts', status: 'M' }],
      }),
    ];
    const events = [
      event({ type: 'run:start', flowId: 'flow', timestamp: at + 1000 }),
      event({
        type: 'tool:call',
        toolCallId: 'read',
        name: 'mcp__flujo__filesystem__read_file',
        args: '{"path":"src/app.ts"}',
        timestamp: at + 2000,
      }),
      event({
        type: 'tool:result',
        toolCallId: 'read',
        name: 'mcp__flujo__filesystem__read_file',
        timestamp: at + 2500,
      }),
      event({
        type: 'run:awaiting_question',
        questionId: 'question',
        questions: [{ prompt: 'Use A?', options: ['Yes', 'No'] }],
        timestamp: at + 3000,
      }),
      event({ type: 'run:done', status: 'completed', timestamp: at + 5000 }),
    ] satisfies ExecutionEvent[];

    const [turn] = turnsOf(messages, events);

    expect(turn.request?.id).toBe('u1');
    expect(turn.answers.map(answer => answer.id)).toEqual(['a1']);
    expect(turn.work.state).toBe('finished');
    expect(turn.work.steps[0]).toMatchObject({ id: 'read', state: 'done' });
    expect(turn.work.changedFiles).toEqual([{ path: 'src/app.ts', status: 'M' }]);
    expect(turn.slots).toEqual([
      expect.objectContaining({ id: 'question', kind: 'question' }),
      expect.objectContaining({ kind: 'files' }),
    ]);
  });

  it('keeps every finished earlier turn identical when only the last turn changes', () => {
    const initialMessages = [
      message('u1', 'user', 'First', at),
      message('a1', 'assistant', 'Done first.', at + 1000),
      message('u2', 'user', 'Second', at + 2000),
      message('a2', 'assistant', 'Starting', at + 3000),
    ];
    const initialEvents = [
      event({ type: 'run:done', status: 'completed', timestamp: at + 1500 }),
      event({ type: 'run:start', flowId: 'flow', timestamp: at + 2500, seq: 2 }),
    ] satisfies ExecutionEvent[];
    const before = turnsOf(initialMessages, initialEvents);
    const after = turnsOf(
      [...initialMessages, message('a3', 'assistant', 'Now finished.', at + 4000)],
      [...initialEvents, event({ type: 'run:done', status: 'completed', timestamp: at + 4500, seq: 3 })],
      before,
    );

    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });

  it('matches a finished build when messages and events arrive one at a time', () => {
    const messages = [
      message('u1', 'user', 'One', at),
      message('a1', 'assistant', 'Answer one.', at + 3000),
      message('u2', 'user', 'Two', at + 4000),
      message('a2', 'assistant', 'Answer two.', at + 7000),
    ];
    const events = [
      event({ type: 'run:start', flowId: 'flow', timestamp: at + 1000 }),
      event({ type: 'tool:call', toolCallId: 'call', name: 'exec_command', args: '{"cmd":"npm test"}', timestamp: at + 2000, seq: 2 }),
      event({ type: 'tool:result', toolCallId: 'call', name: 'exec_command', timestamp: at + 2500, seq: 3 }),
      event({ type: 'run:done', status: 'completed', timestamp: at + 3500, seq: 4 }),
      event({ type: 'run:start', flowId: 'flow', timestamp: at + 5000, seq: 5 }),
      event({ type: 'run:done', status: 'completed', timestamp: at + 8000, seq: 6 }),
    ] satisfies ExecutionEvent[];

    let incremental = [] as ReturnType<typeof turnsOf>;
    for (let timestamp = at; timestamp <= at + 8000; timestamp += 500) {
      incremental = turnsOf(
        messages.filter(item => item.timestamp <= timestamp),
        events.filter(item => item.timestamp <= timestamp),
        incremental,
      );
    }

    expect(incremental).toEqual(turnsOf(messages, events));
  });

  it('nests helper work under the step that started it', () => {
    const events = [
      event({ type: 'run:start', flowId: 'flow', timestamp: at }),
      event({
        type: 'subflow:start',
        subflowId: 'helper-flow',
        subflowName: 'Researcher',
        laneTitle: 'Researcher',
        laneConversationId: 'helper-chat',
        timestamp: at + 100,
        seq: 2,
      }),
      event({
        type: 'tool:call',
        toolCallId: 'nested-read',
        name: 'read_file',
        args: '{"path":"notes.md"}',
        depth: 1,
        timestamp: at + 200,
        seq: 3,
      }),
      event({
        type: 'subflow:done',
        subflowId: 'helper-flow',
        status: 'completed',
        laneTitle: 'Researcher',
        laneConversationId: 'helper-chat',
        timestamp: at + 300,
        seq: 4,
      }),
    ] satisfies ExecutionEvent[];

    const [turn] = turnsOf([message('u', 'user', 'Research', at - 1)], events);
    expect(turn.work.steps).toEqual([
      expect.objectContaining({
        kind: 'helper',
        helperChat: 'helper-chat',
        children: [expect.objectContaining({ id: 'nested-read' })],
      }),
    ]);
  });
});

describe('stepLineOf', () => {
  const cases = [
    ['mcp__flujo__filesystem__read_file', '{"path":"src/app/page.tsx"}', 'Read src/app/page.tsx'],
    ['Read', '{"file_path":"README.md"}', 'Read README.md'],
    ['mcp__flujo__filesystem__edit_file', '{"path":"src/app.ts"}', 'Changed src/app.ts'],
    ['apply_patch', '{"patch":"*** Update File: src/a.ts"}', 'Changed src/a.ts'],
    ['exec_command', '{"cmd":"npm test"}', 'Ran npm test'],
    ['run_command', '{"command":"npm run typecheck"}', 'Ran npm run typecheck'],
    ['mcp__flujo__filesystem__search', '{"path":"src","content":"needle"}', 'Searched src for needle'],
    ['Grep', '{"pattern":"needle","path":"src"}', 'Searched src for needle'],
    ['spawn_agent', '{"message":"Check accessibility","task_name":"review"}', 'Started helper review'],
    ['mcp__flujo__flujo__call_mcp_tool', '{"server":"filesystem","tool":"read_file","args":{"path":"a.txt"}}', 'Read a.txt'],
    ['browser_open', '{"url":"https://example.com"}', 'Opened https://example.com'],
    ['unknown_vendor_tool', '{}', 'Used unknown vendor tool'],
  ] as const;

  it.each(cases)('%s becomes plain work', (name, args, expected) => {
    expect(stepLineOf({ name, arguments: args })).toBe(expected);
  });

  it('uses the catalog translator for every sentence', () => {
    const t = (key: string, values: Record<string, string | number> = {}) => {
      const templates: Record<string, string> = {
        'chat.talk.step.read': 'Leyó {target}',
      };
      return Object.entries(values).reduce(
        (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
        templates[key] ?? key,
      );
    };
    expect(stepLineOf({ name: 'read_file', arguments: '{"path":"uno.txt"}' }, t)).toBe('Leyó uno.txt');
  });
});

describe('streaming and page windows', () => {
  it('keeps finished markdown blocks separate from the open block', () => {
    expect(splitStreamingMarkdown('First paragraph.\n\n- one\n- two\n\nopen')).toEqual({
      finished: ['First paragraph.\n\n', '- one\n', '- two\n\n'],
      open: 'open',
    });
  });

  it('finishes complete code and table rows while keeping the last line open', () => {
    expect(splitStreamingMarkdown('```ts\nconst one = 1;\nconst two')).toEqual({
      finished: ['```ts\n', 'const one = 1;\n'],
      open: 'const two',
    });
    expect(splitStreamingMarkdown('| A | B |\n| 1 | 2 |\n| open')).toEqual({
      finished: ['| A | B |\n', '| 1 | 2 |\n'],
      open: '| open',
    });
  });

  it('keeps the anchor page and fills the memory-scaled budget with nearby pages', () => {
    const pages = Array.from({ length: 7 }, (_, index) => ({
      id: `p${index}`,
      byteSize: 100,
      messages: [],
    }));
    expect(pageWindowOf(pages, 'p3', 350).map(page => page.id)).toEqual(['p2', 'p3', 'p4']);
    expect(pageWindowOf(pages, 'p0', 250).map(page => page.id)).toEqual(['p0', 'p1']);
  });
});
