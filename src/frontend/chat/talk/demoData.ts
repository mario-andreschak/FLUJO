import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import type { TalkPage } from './types';

export const DEMO_NOW = Date.UTC(2026, 11, 23, 12, 0, 0);

function user(id: string, content: string, timestamp: number): FlujoChatMessage {
  return { id, role: 'user', content, timestamp } as FlujoChatMessage;
}

function assistant(
  id: string,
  content: FlujoChatMessage['content'],
  timestamp: number,
  extra: Partial<FlujoChatMessage> = {},
): FlujoChatMessage {
  return { id, role: 'assistant', content, timestamp, ...extra } as FlujoChatMessage;
}

type DemoEvent<Event extends ExecutionEvent = ExecutionEvent> = Event extends ExecutionEvent
  ? Omit<Event, 'conversationId' | 'seq'>
  : never;

function event(seq: number, value: DemoEvent): ExecutionEvent {
  return { conversationId: 'demo-chat', seq, ...value } as ExecutionEvent;
}

function byteSize(messages: readonly FlujoChatMessage[], events: readonly ExecutionEvent[]): number {
  return new TextEncoder().encode(JSON.stringify([messages, events])).byteLength;
}

export function shortDemoPage(picture = false, roomBelow = false): TalkPage {
  const yesterday = DEMO_NOW - 24 * 60 * 60 * 1000;
  const messages = [
    user('u1', 'Why does the build take 12 minutes?', yesterday),
    assistant(
      'a1',
      picture
        ? [
            { type: 'text', text: 'The first measurement is ready.' },
            {
              type: 'image_url',
              image_url: {
                url: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 320"%3E%3Crect width="600" height="320" fill="%235546d8"/%3E%3Ccircle cx="300" cy="160" r="90" fill="%23efedfd"/%3E%3C/svg%3E',
              },
            },
          ] as FlujoChatMessage['content']
        : 'Most of the time goes into the cache key. I measured it twice.',
      yesterday + 10_000,
    ),
    user('u2', 'مرحبا بالعالم. افعل التغييرين وتحقق منهما.', DEMO_NOW),
    assistant(
      'a2',
      [
        'Done. The build now takes 3 minutes and 50 seconds.',
        '',
        '| Check | Result |',
        '| --- | --- |',
        '| Type check | Passed |',
        '| Cache | Reused |',
        '',
        '```text',
        'this-is-a-long-code-line-that-stays-on-one-line-and-scrolls-inside-the-answer-without-making-the-reading-column-or-the-page-wider-than-it-should-be-at-any-supported-size',
        '```',
        ...(roomBelow
          ? Array.from({ length: 18 }, (_, index) => `More measured context ${index + 1}.`)
          : []),
      ].join('\n'),
      DEMO_NOW + 12_000,
      { changedFiles: [{ path: 'src/app.ts', status: 'M' }] },
    ),
  ];
  const events = [
    event(1, { type: 'run:start', flowId: 'build', timestamp: yesterday + 1000 }),
    event(2, {
      type: 'tool:call',
      toolCallId: 'old-read',
      name: 'read_file',
      args: '{"path":"build.yml"}',
      timestamp: yesterday + 2000,
    }),
    event(3, {
      type: 'tool:result',
      toolCallId: 'old-read',
      name: 'read_file',
      timestamp: yesterday + 3000,
    }),
    event(4, { type: 'run:done', status: 'completed', timestamp: yesterday + 9000 }),
    event(5, { type: 'run:start', flowId: 'build', timestamp: DEMO_NOW + 1000 }),
    event(6, {
      type: 'subflow:start',
      subflowId: 'research',
      subflowName: 'Researcher',
      laneTitle: 'Researcher',
      laneConversationId: 'helper-chat',
      timestamp: DEMO_NOW + 2000,
    }),
    event(7, {
      type: 'tool:call',
      toolCallId: 'notes',
      name: 'mcp__flujo__filesystem__read_file',
      args: '{"path":"notes.md"}',
      depth: 1,
      timestamp: DEMO_NOW + 3000,
    }),
    event(8, {
      type: 'tool:result',
      toolCallId: 'notes',
      name: 'mcp__flujo__filesystem__read_file',
      depth: 1,
      timestamp: DEMO_NOW + 4000,
    }),
    event(9, {
      type: 'subflow:done',
      subflowId: 'research',
      status: 'completed',
      laneTitle: 'Researcher',
      laneConversationId: 'helper-chat',
      timestamp: DEMO_NOW + 5000,
    }),
    event(10, {
      type: 'tool:call',
      toolCallId: 'tests',
      name: 'exec_command',
      args: '{"cmd":"npm test"}',
      timestamp: DEMO_NOW + 6000,
    }),
    event(11, {
      type: 'tool:result',
      toolCallId: 'tests',
      name: 'exec_command',
      timestamp: DEMO_NOW + 10_000,
    }),
    event(12, { type: 'run:done', status: 'completed', timestamp: DEMO_NOW + 11_000 }),
  ] satisfies ExecutionEvent[];

  return {
    id: 'short',
    messages,
    events,
    byteSize: byteSize(messages, events),
  };
}

export function generatedPage(
  startTurn: number,
  turnCount: number,
  totalTurns: number,
): TalkPage {
  const messages: FlujoChatMessage[] = [];
  const events: ExecutionEvent[] = [];
  const base = DEMO_NOW - totalTurns * 60_000;

  for (let index = startTurn; index < Math.min(totalTurns, startTurn + turnCount); index += 1) {
    const timestamp = base + index * 60_000;
    const sequence = index * 4 + 1;
    messages.push(
      user(`u-${index}`, `Request ${index + 1}: check this page without moving my place.`, timestamp),
      assistant(
        `a-${index}`,
        `Answer ${index + 1}. The measured result is stable and this paragraph keeps the row tall enough to exercise real scrolling.`,
        timestamp + 20_000,
      ),
    );
    events.push(
      event(sequence, { type: 'run:start', flowId: 'demo', timestamp: timestamp + 2000 }),
      event(sequence + 1, {
        type: 'tool:call',
        toolCallId: `read-${index}`,
        name: index % 2 ? 'read_file' : 'mcp__flujo__filesystem__search',
        args: index % 2
          ? `{"path":"src/page-${index}.tsx"}`
          : `{"path":"src","content":"page-${index}"}`,
        timestamp: timestamp + 5000,
      }),
      event(sequence + 2, {
        type: 'tool:result',
        toolCallId: `read-${index}`,
        name: index % 2 ? 'read_file' : 'mcp__flujo__filesystem__search',
        timestamp: timestamp + 10_000,
      }),
      event(sequence + 3, { type: 'run:done', status: 'completed', timestamp: timestamp + 15_000 }),
    );
  }

  return {
    id: `page-${startTurn}`,
    messages,
    events,
    byteSize: byteSize(messages, events),
    before: startTurn > 0 ? String(Math.max(0, startTurn - turnCount)) : undefined,
    after: startTurn + turnCount < totalTurns
      ? String(Math.min(totalTurns - turnCount, startTurn + turnCount))
      : undefined,
  };
}

export function followingAnswers(count: number): FlujoChatMessage[] {
  return Array.from({ length: count }, (_, index) => assistant(
    `live-answer-${index}`,
    `New answer ${index + 1}. This arrived while you were reading above.`,
    DEMO_NOW + 31_000 + index * 1000,
  ));
}

export function streamedMessage(text: string, totalTurns: number): FlujoChatMessage {
  const timestamp = DEMO_NOW + 30_000;
  return assistant(`a-${totalTurns - 1}`, text, timestamp);
}
