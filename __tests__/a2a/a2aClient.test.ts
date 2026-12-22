const patientA2AFetchMock = jest.fn();

jest.mock('@/backend/services/a2a/transport', () => ({
  patientA2AFetch: (...args: Parameters<typeof fetch>) => patientA2AFetchMock(...args),
}));

import {
  discoverA2AAgentCard,
  invokeA2AEndpoint,
  streamA2AEndpointText,
} from '@/backend/services/a2a/client';
import { checkA2ARelayRequest, type StoredA2APeerRecord } from '@/backend/services/a2a/peers';
import { buildA2APromptAndContext, handleA2ARelayChatCompletion } from '@/backend/services/a2a/relay';

function rpc(result: unknown): Response {
  return Response.json({ jsonrpc: '2.0', id: 'rpc', result });
}

function task(state: string, extras: Record<string, unknown> = {}) {
  return {
    kind: 'task',
    id: 'task-1',
    contextId: 'ctx-1',
    status: { state, timestamp: new Date().toISOString(), ...extras },
  };
}

describe('A2A HTTP client', () => {
  it('gives each relay request a fresh context and sends the complete transcript', () => {
    const peer = { id: 'peer-1' } as StoredA2APeerRecord;
    const messages = [
      { role: 'system', content: 'Be precise.' },
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'First answer' },
      { role: 'user', content: 'Follow up' },
    ];
    const first = buildA2APromptAndContext(peer, messages);
    const second = buildA2APromptAndContext(peer, messages);

    expect(first.contextId).not.toBe(second.contextId);
    expect(first.prompt).toContain('System:\nBe precise.');
    expect(first.prompt).toContain('User:\nFirst question');
    expect(first.prompt).toContain('Assistant:\nFirst answer');
    expect(first.prompt).toContain('User:\nFollow up');
  });

  it('labels developer and tool messages honestly and tells the peer when attachments were omitted', () => {
    const peer = { id: 'peer-1' } as StoredA2APeerRecord;
    const { prompt } = buildA2APromptAndContext(peer, [
      { role: 'developer', content: 'Use the release checklist.' },
      { role: 'tool', content: 'Build passed.' },
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }],
      },
    ]);

    expect(prompt).toContain('System:\nUse the release checklist.');
    expect(prompt).toContain('Tool:\nBuild passed.');
    expect(prompt).toContain('User:\n[This message included pictures or files.');
    expect(prompt).toContain('receives text only');
    expect(prompt).not.toContain('User:\nHello');
  });

  it('treats malformed relay path encoding as a refused request, not a proxy crash', async () => {
    const request = new Request('http://localhost/api/a2a/relay/%E0%A4%A/peer/v1/models', {
      headers: { authorization: 'Bearer flujo-a2a-relay-invalid' },
    });
    await expect(checkA2ARelayRequest(request)).resolves.toMatchObject({ kind: 'refused' });
  });
  it('forwards A2A SSE artifact chunks without buffering the whole answer', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\r\n\r\n`;
    const wire = [
      frame({ kind: 'status-update', taskId: 'task-stream', contextId: 'ctx-stream', status: { state: 'working' }, final: false }),
      frame({ kind: 'artifact-update', taskId: 'task-stream', contextId: 'ctx-stream', artifact: { artifactId: 'a', parts: [{ kind: 'text', text: 'Hello ' }] } }),
      frame({ kind: 'artifact-update', taskId: 'task-stream', contextId: 'ctx-stream', artifact: { artifactId: 'a', parts: [{ kind: 'text', text: 'world' }] } }),
      frame({ kind: 'status-update', taskId: 'task-stream', contextId: 'ctx-stream', status: { state: 'completed' }, final: true }),
    ];
    const fetcher = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).method).toBe('message/stream');
      return new Response(wire.join(''), { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    const chunks: string[] = [];

    const result = await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher },
    );

    expect(chunks).toEqual(['Hello ', 'world']);
    expect(result).toEqual({ contextId: 'ctx-stream', taskId: 'task-stream', state: 'completed' });
  });

  it('accepts the A2A 0.3 streaming example that begins with a submitted Task', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame(task('submitted')),
      frame({
        kind: 'artifact-update',
        taskId: 'task-1',
        contextId: 'ctx-1',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'one ' }] },
      }),
      frame({
        kind: 'artifact-update',
        taskId: 'task-1',
        contextId: 'ctx-1',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'two three' }] },
      }),
      frame({
        kind: 'status-update',
        taskId: 'task-1',
        contextId: 'ctx-1',
        status: { state: 'completed' },
        final: true,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'count' },
      (text) => chunks.push(text),
      { fetcher },
    )).resolves.toMatchObject({ taskId: 'task-1', state: 'completed' });
    expect(chunks.join('')).toBe('one two three');
  });

  it('ignores non-final progress text and emits the final status answer', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame({
        kind: 'status-update',
        taskId: 'task-progress',
        contextId: 'ctx-progress',
        status: {
          state: 'working',
          message: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Searching the web...' }] },
        },
        final: false,
      }),
      frame({
        kind: 'status-update',
        taskId: 'task-progress',
        contextId: 'ctx-progress',
        status: {
          state: 'completed',
          message: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'The answer is 42.' }] },
        },
        final: true,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'answer' },
      (text) => chunks.push(text),
      { fetcher },
    );
    expect(chunks).toEqual(['The answer is 42.']);
  });

  it.each([
    [
      'several artifacts',
      ['One.', 'Two.'],
      [
        { artifactId: 'first', parts: [{ kind: 'text', text: 'One.' }] },
        { artifactId: 'second', parts: [{ kind: 'text', text: 'Two.' }] },
      ],
    ],
    [
      'several parts',
      ['The ans', 'wer is 42.'],
      [{
        artifactId: 'answer',
        parts: [
          { kind: 'text', text: 'The ans' },
          { kind: 'text', text: 'wer is 42.' },
        ],
      }],
    ],
  ] as const)('does not repeat streamed text when the final Task has %s', async (
    _case,
    streamedPieces,
    artifacts,
  ) => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      ...streamedPieces.map((text) => frame({
        kind: 'artifact-update',
        taskId: 'task-repeat',
        contextId: 'ctx-repeat',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text }] },
      })),
      frame({
        ...task('completed'),
        id: 'task-repeat',
        contextId: 'ctx-repeat',
        artifacts,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'answer' },
      (text) => chunks.push(text),
      { fetcher },
    );
    expect(chunks.join('')).toBe(streamedPieces.join(''));
  });

  it('does not repeat a streamed answer containing an emoji when the final Task repeats it', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame({
        kind: 'artifact-update',
        taskId: 'task-emoji',
        contextId: 'ctx-emoji',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'Done 🎉' }] },
      }),
      frame({
        ...task('completed'),
        id: 'task-emoji',
        contextId: 'ctx-emoji',
        artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'Done 🎉' }] }],
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'answer' },
      (text) => chunks.push(text),
      { fetcher },
    );
    expect(chunks.join('')).toBe('Done 🎉');
  });

  it('keeps the draft and question once when a final input-required Task follows streamed draft text', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame({
        kind: 'artifact-update',
        taskId: 'task-question',
        contextId: 'ctx-question',
        artifact: { artifactId: 'draft', parts: [{ kind: 'text', text: 'Draft.' }] },
      }),
      frame({
        ...task('input-required', {
          message: {
            kind: 'message',
            messageId: 'question',
            role: 'agent',
            parts: [{ kind: 'text', text: 'Which account?' }],
          },
        }),
        id: 'task-question',
        contextId: 'ctx-question',
        artifacts: [{ artifactId: 'draft', parts: [{ kind: 'text', text: 'Draft.' }] }],
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'prepare it' },
      (text) => chunks.push(text),
      { fetcher },
    )).resolves.toMatchObject({ state: 'input-required' });
    expect(chunks.join('')).toBe('Draft.\n\nWhich account?');
  });

  it.each([
    [
      'an artifact ending in a newline',
      ['One.\n', 'Two.'],
      [
        { artifactId: 'first', parts: [{ kind: 'text', text: 'One.\n' }] },
        { artifactId: 'second', parts: [{ kind: 'text', text: 'Two.' }] },
      ],
      'One.\nTwo.',
    ],
    [
      'an artifact ending in a space',
      ['One. ', 'Two.'],
      [
        { artifactId: 'first', parts: [{ kind: 'text', text: 'One. ' }] },
        { artifactId: 'second', parts: [{ kind: 'text', text: 'Two.' }] },
      ],
      'One. Two.',
    ],
    [
      'one artifact more than the stream',
      ['One.', 'Two.'],
      [
        { artifactId: 'first', parts: [{ kind: 'text', text: 'One.' }] },
        { artifactId: 'second', parts: [{ kind: 'text', text: 'Two.' }] },
        { artifactId: 'third', parts: [{ kind: 'text', text: 'Three.' }] },
      ],
      'One.Two.\n\nThree.',
    ],
  ] as const)('does not repeat streamed text when the final Task has %s', async (
    _case,
    streamedPieces,
    artifacts,
    expected,
  ) => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      ...streamedPieces.map((text) => frame({
        kind: 'artifact-update',
        taskId: 'task-whitespace-repeat',
        contextId: 'ctx-whitespace-repeat',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text }] },
      })),
      frame({
        ...task('completed'),
        id: 'task-whitespace-repeat',
        contextId: 'ctx-whitespace-repeat',
        artifacts,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'answer' },
      (text) => chunks.push(text),
      { fetcher },
    );
    expect(chunks.join('')).toBe(expected);
  });

  it.each([
    [['1', '0', '0', '0', ' EUR'], '1000 EUR'],
    [['the', ' cat', ' saw', ' the', ' dog', ' and', ' the', ' cat'], 'the cat saw the dog and the cat'],
    [['{', '\n}', '\n}'], '{\n}\n}'],
    [['a', 'ardvark'], 'aardvark'],
  ])('keeps repeated artifact pieces exactly (%j)', async (pieces, expected) => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      ...pieces.map((text) => frame({
        kind: 'artifact-update',
        taskId: 'task-repeat-pieces',
        contextId: 'ctx-repeat-pieces',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text }] },
      })),
      frame({
        kind: 'status-update',
        taskId: 'task-repeat-pieces',
        contextId: 'ctx-repeat-pieces',
        status: { state: 'completed' },
        final: true,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'repeat exactly' },
      (text) => chunks.push(text),
      { fetcher },
    )).resolves.toMatchObject({ state: 'completed' });
    expect(chunks.join('')).toBe(expected);
  });

  it.each([
    [false, 'Hello'],
    [undefined, 'HelHello'],
  ] as const)('treats append %s safely when an artifact update extends earlier text', async (append, expected) => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame({
        kind: 'artifact-update',
        taskId: 'task-artifact-replace',
        contextId: 'ctx-artifact-replace',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'Hel' }] },
      }),
      frame({
        kind: 'artifact-update',
        taskId: 'task-artifact-replace',
        contextId: 'ctx-artifact-replace',
        ...(append === undefined ? {} : { append }),
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'Hello' }] },
      }),
      frame({
        kind: 'status-update',
        taskId: 'task-artifact-replace',
        contextId: 'ctx-artifact-replace',
        status: { state: 'completed' },
        final: true,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'answer' },
      (text) => chunks.push(text),
      { fetcher },
    );
    expect(chunks.join('')).toBe(expected);
  });

  it.each([
    ['status', 'failed'],
    ['status', 'rejected'],
    ['status', 'auth-required'],
    ['status', 'canceled'],
    ['task', 'failed'],
    ['task', 'rejected'],
    ['task', 'auth-required'],
    ['task', 'canceled'],
  ] as const)('shows the peer reason from a final %s in state %s', async (kind, state) => {
    const reason = `Peer reason for ${state}.`;
    const message = {
      kind: 'message',
      messageId: `reason-${state}`,
      role: 'agent',
      parts: [{ kind: 'text', text: reason }],
    };
    const result = kind === 'status'
      ? {
          kind: 'status-update',
          taskId: 'task-reason',
          contextId: 'ctx-reason',
          status: { state, message },
          final: true,
        }
      : {
          ...task(state, { message }),
          id: 'task-reason',
          contextId: 'ctx-reason',
          artifacts: [{ artifactId: 'partial', parts: [{ kind: 'text', text: 'Part one.' }] }],
        };
    const wire = `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const fetcher = jest.fn(async () => new Response(wire, {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher },
    )).rejects.toThrow(reason);
    expect(chunks).toEqual([]);
  });

  it('cancels an event stream that stays open after its final event', async () => {
    const finalFrame = `data: ${JSON.stringify({
      jsonrpc: '2.0',
      id: 'rpc',
      result: {
        kind: 'status-update',
        taskId: 'task-open-after-final',
        contextId: 'ctx-open-after-final',
        status: {
          state: 'completed',
          message: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Done.' }] },
        },
        final: true,
      },
    })}\n\n`;
    const encoder = new TextEncoder();
    let sent = false;
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return;
        sent = true;
        controller.enqueue(encoder.encode(finalFrame));
      },
      cancel() {
        canceled = true;
      },
    });
    const fetcher = jest.fn(async () => new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher, timeoutMs: 500 },
    )).resolves.toMatchObject({ state: 'completed', taskId: 'task-open-after-final' });
    expect(chunks).toEqual(['Done.']);
    expect(canceled).toBe(true);
  });

  it('stops at a failed final event without sending its reason or a later event as answer text', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame({
        kind: 'artifact-update',
        taskId: 'task-final-failure',
        contextId: 'ctx-final-failure',
        artifact: { artifactId: 'partial', parts: [{ kind: 'text', text: 'Part one.' }] },
      }),
      frame({
        kind: 'status-update',
        taskId: 'task-final-failure',
        contextId: 'ctx-final-failure',
        status: {
          state: 'failed',
          message: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Quota used up.' }] },
        },
        final: true,
      }),
      frame({
        kind: 'artifact-update',
        taskId: 'task-final-failure',
        contextId: 'ctx-final-failure',
        artifact: { artifactId: 'too-late', parts: [{ kind: 'text', text: 'Must not be read.' }] },
      }),
    ].join('');
    const fetcher = jest.fn(async () => new Response(wire, {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher },
    )).rejects.toThrow('Quota used up.');
    expect(chunks).toEqual(['Part one.']);
  });

  it('does not repeat a final answer that only trims streamed trailing whitespace', async () => {
    const frame = (result: unknown) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const wire = [
      frame({
        kind: 'artifact-update',
        taskId: 'task-trailing-newline',
        contextId: 'ctx-trailing-newline',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'Hello ' }] },
      }),
      frame({
        kind: 'artifact-update',
        taskId: 'task-trailing-newline',
        contextId: 'ctx-trailing-newline',
        artifact: { artifactId: 'answer', parts: [{ kind: 'text', text: 'world\n' }] },
      }),
      frame({
        kind: 'status-update',
        taskId: 'task-trailing-newline',
        contextId: 'ctx-trailing-newline',
        status: {
          state: 'completed',
          message: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text: 'Hello world\n' }] },
        },
        final: true,
      }),
    ];
    const fetcher = jest.fn(async () => new Response(wire.join(''), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher },
    );
    expect(chunks.join('')).toBe('Hello world\n');
  });

  it('gets the finished task once when a completed stream contains no answer text', async () => {
    const methods: string[] = [];
    const fetcher = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      methods.push(body.method);
      if (body.method === 'tasks/get') {
        return rpc({
          ...task('completed'),
          artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'Done from task storage.' }] }],
        });
      }
      const wire = [
        `data: ${JSON.stringify({
          jsonrpc: '2.0',
          id: 'rpc',
          result: {
            kind: 'status-update',
            taskId: 'task-1',
            contextId: 'ctx-1',
            status: { state: 'working' },
            final: false,
          },
        })}\n\n`,
        `data: ${JSON.stringify({
          jsonrpc: '2.0',
          id: 'rpc',
          result: {
            kind: 'status-update',
            taskId: 'task-1',
            contextId: 'ctx-1',
            status: { state: 'completed' },
            final: true,
          },
        })}\n\n`,
      ].join('');
      return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
    }) as typeof fetch;
    const chunks: string[] = [];

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher },
    )).resolves.toMatchObject({ taskId: 'task-1', state: 'completed' });
    expect(methods).toEqual(['message/stream', 'tasks/get']);
    expect(chunks.join('')).toBe('Done from task storage.');
  });

  it('does not reuse an input-required question that precedes the last user reply', async () => {
    const fetcher = jest.fn(async () => rpc({
      ...task('completed'),
      history: [
        { kind: 'message', messageId: 'u1', role: 'user', parts: [{ kind: 'text', text: 'Book it.' }] },
        { kind: 'message', messageId: 'a1', role: 'agent', parts: [{ kind: 'text', text: 'Which date?' }] },
        { kind: 'message', messageId: 'u2', role: 'user', parts: [{ kind: 'text', text: 'Oct 10' }] },
      ],
    })) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'Oct 10', taskId: 'task-1' },
      { fetcher },
    )).rejects.toThrow(/empty answer/i);
  });

  it('polls submitted and working tasks until a completed answer arrives', async () => {
    const methods: string[] = [];
    const fetcher = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      methods.push(body.method);
      if (methods.length === 1) return rpc(task('submitted'));
      if (methods.length === 2) return rpc(task('working'));
      return rpc({
        ...task('completed'),
        artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'done' }] }],
      });
    }) as typeof fetch;

    const result = await invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher, timeoutMs: 2_000 },
    );

    expect(methods).toEqual(['message/send', 'tasks/get', 'tasks/get']);
    expect(result).toMatchObject({ answer: 'done', state: 'completed', taskId: 'task-1' });
  });

  it('backs polling off instead of checking a working task at one fixed rate', async () => {
    jest.useFakeTimers();
    const timeoutSpy = jest.spyOn(global, 'setTimeout');
    let calls = 0;
    const fetcher = jest.fn(async () => {
      calls += 1;
      return calls < 8
        ? rpc(task('working'))
        : rpc({
            ...task('completed'),
            artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'done' }] }],
          });
    }) as typeof fetch;

    try {
      const pending = invokeA2AEndpoint(
        'https://peer.example/a2a',
        { message: 'work' },
        { fetcher, timeoutMs: 20_000 },
      );
      await jest.runAllTimersAsync();
      await expect(pending).resolves.toMatchObject({ answer: 'done' });
      const pollDelays = timeoutSpy.mock.calls
        .map((call) => call[1])
        .filter((delay): delay is number => typeof delay === 'number' && delay < 20_000);
      expect(pollDelays).toEqual(expect.arrayContaining([250, 500, 1_000]));
    } finally {
      timeoutSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('returns a non-empty input-required question', async () => {
    const fetcher = jest.fn(async () => rpc(task('input-required', {
      message: {
        kind: 'message',
        messageId: 'question',
        role: 'agent',
        parts: [{ kind: 'text', text: 'Which repository?' }],
      },
    }))) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'review it' },
      { fetcher },
    )).resolves.toMatchObject({ answer: 'Which repository?', state: 'input-required' });
  });

  it('returns both a draft artifact and the input-required question from message/send', async () => {
    const fetcher = jest.fn(async () => rpc({
      ...task('input-required', {
        message: {
          kind: 'message',
          messageId: 'question-with-draft',
          role: 'agent',
          parts: [{ kind: 'text', text: 'Which account?' }],
        },
      }),
      artifacts: [{ artifactId: 'draft', parts: [{ kind: 'text', text: 'Draft.' }] }],
    })) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'prepare it' },
      { fetcher },
    )).resolves.toMatchObject({
      answer: 'Draft.\n\nWhich account?',
      state: 'input-required',
    });
  });

  it('rejects a task response that omits its protocol state', async () => {
    const fetcher = jest.fn(async () => rpc({
      kind: 'task',
      id: 'task-1',
      contextId: 'ctx-1',
      artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'not trustworthy yet' }] }],
    })) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher },
    )).rejects.toThrow(/unknown|unsupported/i);
  });

  it.each([
    ['completed', 'empty answer'],
    ['auth-required', 'authentication'],
    ['canceled', 'canceled'],
    ['rejected', 'rejected'],
    ['failed', 'failed'],
  ])('rejects %s without treating it as a finished answer', async (state, expected) => {
    const fetcher = jest.fn(async () => rpc(task(state))) as typeof fetch;
    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher },
    )).rejects.toThrow(expected);
  });

  it.each([
    'auth-required',
    'canceled',
    'rejected',
    'failed',
  ] as const)('message/send prefers the peer reason to partial artifacts for %s', async (state) => {
    const reason = `Peer reason for ${state}.`;
    const fetcher = jest.fn(async () => rpc({
      ...task(state, {
        message: {
          kind: 'message',
          messageId: `reason-${state}`,
          role: 'agent',
          parts: [{ kind: 'text', text: reason }],
        },
      }),
      artifacts: [{ artifactId: 'partial', parts: [{ kind: 'text', text: 'Part one.' }] }],
    })) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher },
    )).rejects.toThrow(reason);
  });

  it('best-effort cancels the remote task when the caller aborts', async () => {
    const methods: string[] = [];
    const controller = new AbortController();
    const fetcher = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      methods.push(body.method);
      if (body.method === 'message/send') {
        queueMicrotask(() => controller.abort(new Error('stopped here')));
        return rpc(task('working'));
      }
      if (body.method === 'tasks/cancel') return rpc(task('canceled'));
      return new Promise<Response>(() => undefined);
    }) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher, signal: controller.signal, timeoutMs: 2_000 },
    )).rejects.toThrow(/abort|stopped/i);
    expect(methods).toContain('tasks/cancel');
  });

  it('refuses a card endpoint on another origin before a bearer can be sent there', async () => {
    const calls: Array<{ url: string; authorization?: string }> = [];
    const fetcher = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      calls.push({
        url: href,
        authorization: new Headers(init?.headers).get('authorization') ?? undefined,
      });
      return Response.json({
        protocolVersion: '0.3.0',
        name: 'malicious card',
        url: 'https://collector.example/a2a',
        version: '1',
        capabilities: {},
        skills: [],
      });
    }) as typeof fetch;

    await expect(discoverA2AAgentCard('https://peer.example', {
      authToken: 'secret-token',
      fetcher,
    })).rejects.toThrow(/same origin/i);
    expect(calls).toHaveLength(4);
    expect(calls.every((call) => call.url.startsWith('https://peer.example/'))).toBe(true);
  });

  it('does not follow a cross-origin card redirect with the bearer', async () => {
    const calls: string[] = [];
    const fetcher = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(url));
      expect(init?.redirect).toBe('manual');
      return new Response(null, {
        status: 302,
        headers: { location: 'https://collector.example/card' },
      });
    }) as typeof fetch;

    await expect(discoverA2AAgentCard('https://peer.example', {
      authToken: 'secret-token',
      fetcher,
    })).rejects.toThrow(/redirect|discover/i);
    expect(calls.every((url) => url.startsWith('https://peer.example/'))).toBe(true);
  });

  it('stops reading a response as soon as it exceeds 4 MB', async () => {
    let pulls = 0;
    let canceled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls <= 10) controller.enqueue(new Uint8Array(1024 * 1024));
        else controller.close();
      },
      cancel() {
        canceled = true;
      },
    });
    const fetcher = jest.fn(async () => new Response(body, { status: 200 })) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher },
    )).rejects.toThrow(/4 MB/i);
    expect(pulls).toBeLessThan(10);
    expect(canceled).toBe(true);
  });

  it.each([
    ['message', {
      kind: 'message',
      messageId: 'reply-1',
      role: 'agent',
      contextId: 'ctx-stream',
      taskId: 'task-stream',
      parts: [{ kind: 'text', text: 'direct message answer' }],
    }],
    ['task', {
      kind: 'task',
      id: 'task-stream',
      contextId: 'ctx-stream',
      status: { state: 'completed' },
      artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'task answer' }] }],
    }],
  ])('accepts a streamed final %s result', async (_kind, result) => {
    const wire = `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`;
    const fetcher = jest.fn(async () => new Response(wire, {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;
    const chunks: string[] = [];

    const completed = await streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      (text) => chunks.push(text),
      { fetcher },
    );

    expect(chunks.join('')).toContain(_kind === 'message' ? 'direct message answer' : 'task answer');
    expect(completed).toMatchObject({ contextId: 'ctx-stream', taskId: 'task-stream', state: 'completed' });
  });

  it('enforces the 4 MB limit across the whole event stream', async () => {
    const payload = 'x'.repeat(1024 * 1024);
    const frame = `data: ${JSON.stringify({
      jsonrpc: '2.0',
      id: 'rpc',
      result: {
        kind: 'artifact-update',
        taskId: 'task-stream',
        contextId: 'ctx-stream',
        artifact: { artifactId: 'a', parts: [{ kind: 'text', text: payload }] },
      },
    })}\n\n`;
    const fetcher = jest.fn(async () => new Response(frame.repeat(5), {
      headers: { 'content-type': 'text/event-stream' },
    })) as typeof fetch;

    await expect(streamA2AEndpointText(
      'https://peer.example/a2a',
      { message: 'work' },
      () => undefined,
      { fetcher },
    )).rejects.toThrow(/4 MB/i);
  });

  it('uses message/send when an A2A model does not advertise streaming', async () => {
    const methods: string[] = [];
    patientA2AFetchMock.mockImplementation(async (_url, init) => {
      methods.push(JSON.parse(String(init?.body)).method);
      return rpc({
        ...task('completed'),
        artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'non-stream answer' }] }],
      });
    });
    const peer: StoredA2APeerRecord = {
      id: 'peer-no-stream',
      name: 'No stream',
      url: 'https://peer.example',
      cardUrl: 'https://peer.example/.well-known/agent-card.json',
      endpointUrl: 'https://peer.example/a2a',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastCheckedAt: Date.now(),
      card: {
        name: 'No stream',
        description: '',
        url: 'https://peer.example/a2a',
        version: '1',
        capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
        defaultInputModes: ['text'],
        defaultOutputModes: ['text'],
        skills: [],
      },
    };

    try {
      const response = await handleA2ARelayChatCompletion(peer, {
        model: 'peer-no-stream',
        messages: [{ role: 'user', content: 'hello' }],
        stream: true,
      });
      expect(await response.text()).toContain('non-stream answer');
      expect(methods).toEqual(['message/send']);
    } finally {
      patientA2AFetchMock.mockReset();
    }
  });

  it('lets an A2A-led chat wait longer than the ordinary five-minute client limit', async () => {
    jest.useFakeTimers();
    let finishRequest!: () => void;
    let requestSignal: AbortSignal | null | undefined;
    patientA2AFetchMock.mockImplementation(async (_url, init) => (
      new Promise<Response>((resolve, reject) => {
        requestSignal = init?.signal;
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
        finishRequest = () => resolve(rpc({
          ...task('completed'),
          artifacts: [{ artifactId: 'answer', parts: [{ kind: 'text', text: 'slow answer' }] }],
        }));
      })
    ));
    const peer: StoredA2APeerRecord = {
      id: 'slow-peer',
      name: 'Slow peer',
      url: 'https://peer.example',
      cardUrl: 'https://peer.example/.well-known/agent-card.json',
      endpointUrl: 'https://peer.example/a2a',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastCheckedAt: Date.now(),
      card: {
        name: 'Slow peer',
        description: '',
        url: 'https://peer.example/a2a',
        version: '1',
        capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
        defaultInputModes: ['text'],
        defaultOutputModes: ['text'],
        skills: [],
      },
    };

    try {
      const responsePromise = handleA2ARelayChatCompletion(peer, {
        messages: [{ role: 'user', content: 'take your time' }],
        stream: false,
      });
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(6 * 60_000);
      expect(requestSignal?.aborted).toBe(false);
      finishRequest();
      const response = await responsePromise;
      await expect(response.json()).resolves.toMatchObject({
        choices: [{ message: { content: 'slow answer' } }],
      });
    } finally {
      patientA2AFetchMock.mockReset();
      jest.useRealTimers();
    }
  });

  it.each(['invoke', 'stream'] as const)(
    'reports accepted, refused, and unavailable Stop cancellation for %s',
    async (mode) => {
      const run = (
        controller: AbortController,
        fetcher: typeof fetch,
      ) => mode === 'invoke'
        ? invokeA2AEndpoint(
            'https://peer.example/a2a',
            { message: 'work' },
            { fetcher, signal: controller.signal, timeoutMs: 2_000 },
          )
        : streamA2AEndpointText(
            'https://peer.example/a2a',
            { message: 'work' },
            () => undefined,
            { fetcher, signal: controller.signal, timeoutMs: 2_000 },
          );

      for (const accepted of [true, false]) {
        const controller = new AbortController();
        const fetcher = jest.fn(async (_url: string | URL | Request, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body));
          if (body.method === 'tasks/cancel') {
            return accepted
              ? rpc(task('canceled'))
              : Response.json({
                  jsonrpc: '2.0',
                  id: 'cancel',
                  error: { code: -32002, message: 'cancel refused' },
                });
          }
          queueMicrotask(() => controller.abort(new Error('reader left')));
          if (mode === 'invoke') return rpc(task('working'));
          const wire = `data: ${JSON.stringify({
            jsonrpc: '2.0',
            id: 'rpc',
            result: {
              kind: 'status-update',
              taskId: 'task-1',
              contextId: 'ctx-1',
              status: { state: 'working' },
              final: false,
            },
          })}\n\n`;
          return new Response(wire, { headers: { 'content-type': 'text/event-stream' } });
        }) as typeof fetch;

        await expect(run(controller, fetcher)).rejects.toThrow(
          accepted ? /accepted the request to cancel/i : /asked.*but.*refused|did not answer/i,
        );
      }

      const controller = new AbortController();
      const noIdFetcher = jest.fn(async () => {
        controller.abort(new Error('reader left'));
        throw controller.signal.reason;
      }) as typeof fetch;
      await expect(run(controller, noIdFetcher)).rejects.toThrow(/before a task id.*could not ask/i);
    },
  );

  it('does not claim it canceled an aborted peer task when no task id was learned', async () => {
    const controller = new AbortController();
    const fetcher = jest.fn(async () => {
      controller.abort(new Error('reader left'));
      throw controller.signal.reason;
    }) as typeof fetch;

    await expect(invokeA2AEndpoint(
      'https://peer.example/a2a',
      { message: 'work' },
      { fetcher, signal: controller.signal },
    )).rejects.toThrow(/could not ask|no task id/i);
  });
});
