/**
 * Lost connections, steering and compaction carry on the ordinary Codex
 * thread, against fake app-server processes FLUJO can start one after another.
 * The recorded real-Codex cases live in codexAppServerProtocolReplay.test.ts.
 */
import { createCodexAppServerThread, CODEX_CONTINUE_AFTER_DROP } from '@/backend/services/model/adapters/codexAppServerThread';
import { startOwnedCodexAppServer, CodexAppServerRpcError } from '@/backend/services/model/adapters/codexAppServerProcess';

jest.mock('@/backend/services/model/adapters/codexAppServerProcess', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/codexAppServerProcess'),
  startOwnedCodexAppServer: jest.fn(), assertCodexOwnedProcessRegistration: jest.fn(),
}));

const mockLog = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
jest.mock('@/utils/logger', () => ({ createLogger: () => ({
  debug: (...args: unknown[]) => mockLog.debug(...args), info: (...args: unknown[]) => mockLog.info(...args),
  warn: (...args: unknown[]) => mockLog.warn(...args), error: (...args: unknown[]) => mockLog.error(...args),
}) }));
beforeEach(() => { mockLog.warn.mockClear(); });

type Handler = (method: string, params: Record<string, unknown>, process: FakeProcess) => unknown;
type FakeProcess = { emit(method: string, params: unknown): void; drop(): void; sent: [string, Record<string, unknown>][]; held: boolean[] };
const unavailable = () => new Error('Owned Codex app-server transport is unavailable.');
const usage = { total: { inputTokens: 10, outputTokens: 2 }, last: { inputTokens: 10, outputTokens: 2 } };
let processes: FakeProcess[];
/** One handler per process FLUJO starts; a handler may drop its process. */
function fakeProcesses(...handlers: Handler[]) {
  processes = [];
  jest.mocked(startOwnedCodexAppServer).mockReset().mockImplementation(async input => {
    const handler = handlers[processes.length];
    if (!handler) throw new Error('FLUJO started an unexpected Codex process.');
    let ended = false, finish!: () => void;
    const close = new Promise<void>(resolve => { finish = () => { ended = true; resolve(); }; });
    const fake: FakeProcess = {
      sent: [], held: [],
      emit: (method, params) => {
        if (!ended) input.onNotification({ method, params: params && typeof params === 'object' ? { threadId: 'thread-1', ...params } : params });
      },
      drop: finish,
    };
    processes.push(fake);
    return {
      stop: jest.fn(async () => finish()), notify: jest.fn(), holdOutput: (hold: boolean) => { fake.held.push(hold); }, registration: { ended: close, close, requestStop: finish },
      request: async (method: string, params: Record<string, unknown>) => {
        if (ended) throw unavailable();
        fake.sent.push([method, params]);
        // Like the real transport, a lost connection fails every pending request.
        const answer = await Promise.race([handler(method, params, fake), close.then(() => { throw unavailable(); })]);
        if (ended) throw unavailable();
        return answer;
      },
    } as unknown as Awaited<ReturnType<typeof startOwnedCodexAppServer>>;
  });
}
/** Answers every handshake and resume; `turns` is the newest-turns page. */
const base = (turns: unknown[] = []): Handler => method => {
  if (method === 'initialize') return { userAgent: 'flujo_conversation/0.166.0 (test)' };
  if (method === 'thread/resume' || method === 'thread/start') return { thread: { id: 'thread-1', turns: [] }, model: 'model' };
  if (method === 'thread/turns/list') return { data: [...turns].reverse(), nextCursor: null };
  return undefined;
};
const make = (extra: Partial<Parameters<typeof createCodexAppServerThread>[0]> = {}) => createCodexAppServerThread({
  executable: 'owned-cli', env: { NODE_ENV: 'test' }, config: {}, options: { model: 'model', workingDirectory: '/managed' },
  developerInstructions: 'Trusted', resumeThreadId: 'thread-1', serviceTier: 'default', onUsage: jest.fn(), ...extra,
});
async function drain(thread: ReturnType<typeof make>, prompt = 'input') {
  const { events } = await thread.runStreamed(prompt, {});
  const seen: { type: string; item?: { text?: string } }[] = [];
  for await (const event of events) seen.push(event as typeof seen[number]);
  return seen;
}
const completeTurn = (fake: FakeProcess, turnId: string, text: string) => setImmediate(() => {
  fake.emit('item/completed', { turnId, item: { id: `msg-${turnId}`, type: 'agentMessage', text } });
  fake.emit('turn/completed', { turn: { id: turnId, status: 'completed' } });
});
const turnStarts = () => processes.flatMap(process => process.sent.filter(([method]) => method === 'turn/start').map(([, params]) => params));

it('sends the speed tier with resume and a client id with every input', async () => {
  fakeProcesses((method, params, fake) => {
    if (method === 'turn/start') { completeTurn(fake, 'turn-1', 'done'); return { turn: { id: 'turn-1' } }; }
    return base()(method, params, fake);
  });
  await drain(make({ serviceTier: 'priority' }));
  expect(processes[0].sent.find(([method]) => method === 'thread/resume')![1]).toMatchObject({ serviceTier: 'priority', excludeTurns: true });
  expect(turnStarts()[0].clientUserMessageId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
});

it('shows the answer of a turn Codex finished before the drop, sends nothing again and leaves its usage unknown', async () => {
  let clientId = '';
  fakeProcesses(
    (method, params, fake) => {
      if (method !== 'turn/start') return base()(method, params, fake);
      clientId = params.clientUserMessageId as string;
      setImmediate(() => fake.drop());
      return new Promise(() => {});
    },
    (method, params, fake) => base([{ id: 'turn-1', status: 'completed', items: [
      { type: 'userMessage', id: 'u1', clientId },
      { type: 'agentMessage', id: 'msg-1', text: 'Finished before the drop.', phase: 'final_answer' },
    ] }])(method, params, fake),
  );
  const thread = make();
  const events = await drain(thread);
  expect(turnStarts()).toHaveLength(1);
  expect(events.filter(event => event.type === 'item.completed').map(event => event.item?.text)).toEqual(['Finished before the drop.']);
  expect(events.at(-1)?.type).toBe('turn.completed');
  expect(thread.completedTurnId()).toBe('turn-1');
  expect(thread.usageUnknown()).toBe(true);
  await thread.close();
});

it('reports a turn that failed before the drop instead of continuing it', async () => {
  let clientId = '';
  fakeProcesses(
    (method, params, fake) => {
      if (method !== 'turn/start') return base()(method, params, fake);
      clientId = params.clientUserMessageId as string;
      setImmediate(() => fake.drop());
      return { turn: { id: 'turn-1' } };
    },
    (method, params, fake) => base([{ id: 'turn-1', status: 'failed', error: { message: 'limit', codexErrorInfo: 'usageLimitExceeded' },
      items: [{ type: 'userMessage', id: 'u1', clientId }] }])(method, params, fake),
  );
  const events = await drain(make());
  expect(turnStarts()).toHaveLength(1);
  expect(events.at(-1)).toMatchObject({ type: 'turn.failed', error: { message: expect.stringContaining('used up its Codex allowance') } });
});

it('stops after repeated drops without confirming, and never sends the input blindly', async () => {
  const dropping: Handler = (method, params, fake) => {
    if (method === 'turn/start') { setImmediate(() => fake.drop()); return new Promise(() => {}); }
    return base()(method, params, fake);
  };
  fakeProcesses(dropping, dropping, dropping);
  await expect(drain(make())).rejects.toThrow('could not confirm what Codex received. FLUJO did not send the input again.');
  // One input, then one resend per confirmed absence; the third drop is not followed by another send.
  expect(turnStarts()).toHaveLength(3);
  expect(new Set(turnStarts().map(params => params.clientUserMessageId)).size).toBe(1);
});

it('continues an interrupted turn on the new connection without the original input', async () => {
  let clientId = '';
  fakeProcesses(
    (method, params, fake) => {
      if (method !== 'turn/start') return base()(method, params, fake);
      clientId = params.clientUserMessageId as string;
      setImmediate(() => fake.drop());
      return { turn: { id: 'turn-1' } };
    },
    (method, params, fake) => {
      if (method === 'turn/start') { completeTurn(fake, 'turn-2', 'Continued.'); return { turn: { id: 'turn-2' } }; }
      return base([{ id: 'turn-1', status: 'interrupted', items: [{ type: 'userMessage', id: 'u1', clientId }] }])(method, params, fake);
    },
  );
  const events = await drain(make(), 'original input');
  expect(turnStarts().map(params => (params.input as { text: string }[])[0].text)).toEqual(['original input', CODEX_CONTINUE_AFTER_DROP]);
  expect(events.filter(event => event.type === 'item.completed').map(event => event.item?.text)).toEqual(['Continued.']);
});

it.each([[true, true], [false, false]])('settles a steer lost with the connection by looking it up (Codex has it: %s)', async (recorded, expected) => {
  let steerId = '', clientId = '';
  let steerSent!: () => void;
  const steering = new Promise<void>(resolve => { steerSent = resolve; });
  fakeProcesses(
    (method, params, fake) => {
      if (method === 'turn/start') { clientId = params.clientUserMessageId as string; return { turn: { id: 'turn-1' } }; }
      if (method === 'turn/steer') { steerId = params.clientUserMessageId as string; steerSent(); setImmediate(() => fake.drop()); return new Promise(() => {}); }
      return base()(method, params, fake);
    },
    (method, params, fake) => base([{ id: 'turn-1', status: 'completed', items: [
      { type: 'userMessage', id: 'u1', clientId },
      ...(recorded ? [{ type: 'userMessage', id: 'u2', clientId: steerId }] : []),
      { type: 'agentMessage', id: 'msg-1', text: 'Answered.' },
    ] }])(method, params, fake),
  );
  const thread = make();
  const { events } = await thread.runStreamed('input', {});
  await events.next(); await events.next();
  const draining = (async () => { for await (const _event of events) { /* drain */ } })();
  await new Promise(resolve => setImmediate(resolve));
  const steered = thread.steer('also this');
  await steering;
  expect(await steered).toBe(expected);
  await draining;
  expect(turnStarts()).toHaveLength(1);
  await thread.close();
});

it.each(['refused', 'never used'])('marks the thread unusable when Codex compacts and the carry is %s', async outcome => {
  const onNotResumable = jest.fn();
  fakeProcesses((method, params, fake) => {
    if (method === 'turn/start') {
      setImmediate(() => fake.emit('item/started', { turnId: 'turn-1', item: { id: 'c1', type: 'contextCompaction' } }));
      return { turn: { id: 'turn-1' } };
    }
    if (method === 'turn/steer') {
      setImmediate(() => completeTurn(fake, 'turn-1', 'done'));
      if (outcome === 'refused') throw new CodexAppServerRpcError(-32600);
      return { turnId: 'turn-1' };
    }
    return base()(method, params, fake);
  });
  const events = await drain(make({ compactionCarry: () => 'carry', onNotResumable }));
  expect(events.at(-1)?.type).toBe('turn.completed');
  expect(onNotResumable).toHaveBeenCalledTimes(1);
});

it.each([
  ['its standing instructions', 'turn/steer', { id: 'c1', type: 'contextCompaction' }],
  ['the end of a turn with a question', 'turn/interrupt', { id: 'q1', type: 'agentMessage', text: 'Which?', delivery: 'async', questions: [{ title: 'Which?' }] }],
])('Stop is immediate while Codex does not react to %s', async (_name, unanswered, item) => {
  const controller = new AbortController();
  fakeProcesses((method, params, fake) => {
    if (method === 'turn/start') {
      setImmediate(() => fake.emit(item.type === 'agentMessage' ? 'item/completed' : 'item/started', { turnId: 'turn-1', item }));
      return { turn: { id: 'turn-1' } };
    }
    if (method === unanswered || method === 'turn/interrupt') {
      if (method === unanswered) setImmediate(() => controller.abort());
      return new Promise(() => {});
    }
    return base()(method, params, fake);
  });
  const thread = make({ compactionCarry: () => 'carry', onAsyncQuestion: async () => ({ action: 'decline' }) });
  const { events } = await thread.runStreamed('input', { signal: controller.signal });
  await expect((async () => { for await (const _event of events) { /* drain */ } })()).rejects.toThrow('aborted');
  processes[0].drop();
  await thread.close();
});

it('is closed only when everything of every Codex it started has ended', async () => {
  let clientId = '';
  const helpers: (() => void)[] = [];
  fakeProcesses((method, params, fake) => {
    if (method !== 'turn/start') return base()(method, params, fake);
    clientId = params.clientUserMessageId as string;
    setImmediate(() => fake.drop());
    return { turn: { id: 'turn-1' } };
  }, (method, params, fake) => base([{ id: 'turn-1', status: 'completed', items: [{ type: 'userMessage', id: 'u1', clientId }] }])(method, params, fake));
  const start = jest.mocked(startOwnedCodexAppServer).getMockImplementation()!;
  jest.mocked(startOwnedCodexAppServer).mockImplementation(async input => {
    await input.register({ close: new Promise<void>(resolve => { helpers.push(resolve); }) } as Parameters<typeof input.register>[0]);
    return start(input);
  });
  const thread = make();
  await drain(thread);
  await thread.close();
  let closed = false;
  const closing = thread.whenClosed()!.then(() => { closed = true; });
  expect(helpers).toHaveLength(2);
  helpers[1]();
  await new Promise(resolve => setImmediate(resolve));
  expect(closed).toBe(false);
  helpers[0]();
  await closing;
});

it('starts once more when the first start-up connection is lost before anything was sent', async () => {
  fakeProcesses(
    (method, params, fake) => {
      if (method === 'thread/resume') { setImmediate(() => fake.drop()); return new Promise(() => {}); }
      return base()(method, params, fake);
    },
    (method, params, fake) => {
      if (method === 'turn/start') { completeTurn(fake, 'turn-1', 'done'); return { turn: { id: 'turn-1' } }; }
      return base()(method, params, fake);
    },
  );
  const events = await drain(make());
  expect(processes).toHaveLength(2);
  expect(events.at(-1)?.type).toBe('turn.completed');
});

it('reads inline history from a Codex that ignores excludeTurns, and resumes when an older Codex has no turn list', async () => {
  fakeProcesses((method, params, fake) => {
    if (method === 'thread/resume') return { thread: { id: 'thread-1', turns: [{ id: 'old-turn', status: 'completed', items: [] }] }, model: 'model' };
    if (method === 'turn/start') {
      setImmediate(() => fake.emit('thread/tokenUsage/updated', { turnId: 'old-turn', tokenUsage: usage }));
      completeTurn(fake, 'turn-1', 'done');
      return { turn: { id: 'turn-1' } };
    }
    return base()(method, params, fake);
  });
  const onUsage = jest.fn();
  await drain(make({ onUsage }));
  expect(processes[0].sent.some(([method]) => method === 'thread/turns/list')).toBe(false);
  // The replayed totals of the earlier turn are not counted again.
  expect(onUsage).not.toHaveBeenCalled();

  fakeProcesses((method, params, fake) => {
    if (method === 'thread/turns/list') throw new CodexAppServerRpcError(-32601);
    if (method === 'turn/start') { completeTurn(fake, 'turn-1', 'done'); return { turn: { id: 'turn-1' } }; }
    return base()(method, params, fake);
  });
  expect((await drain(make())).at(-1)?.type).toBe('turn.completed');
});

describe('a finished answer is never lost', () => {
  const tool = { id: 'tool-1', type: 'mcpToolCall', server: 'flujo', tool: 'write' };
  const answer = { id: 'msg-1', type: 'agentMessage', text: 'The finished answer.', phase: 'final_answer' };
  /** What Codex sends once it has the input. */
  const codexSends = (script: (send: FakeProcess['emit'], fake: FakeProcess) => void): Handler => (method, params, fake) => {
    if (method !== 'turn/start') return base()(method, params, fake);
    setImmediate(() => script((name, body) => fake.emit(name, name === 'turn/completed' ? body
      : body && typeof body === 'object' ? { turnId: 'turn-1', ...body } : body), fake));
    return { turn: { id: 'turn-1' } };
  };
  const ended = (status: unknown = 'completed', extra = {}) => ({ turn: { id: 'turn-1', status, ...extra } });
  async function run(script: Parameters<typeof codexSends>[0], extra: Parameters<typeof make>[0] = {}) {
    fakeProcesses(codexSends(script));
    const onNotResumable = jest.fn(), thread = make({ onNotResumable, ...extra });
    const events = await drain(thread);
    expect(turnStarts()).toHaveLength(1);
    return { thread, onNotResumable, types: events.map(event => event.type).slice(2),
      texts: events.filter(event => event.type === 'item.completed' && event.item?.text).map(event => event.item!.text) };
  }
  const notes = () => mockLog.warn.mock.calls.map(([, detail]) => (detail as { kind: string }).kind);

  it('counts although Codex never said that a tool call ended; the next turn starts from the saved chat', async () => {
    const { thread, types, texts, onNotResumable } = await run(send => {
      send('item/started', { item: { ...tool, status: 'inProgress' } });
      send('item/completed', { item: answer });
      send('turn/completed', ended());
    });
    expect(texts).toEqual(['The finished answer.']);
    expect(types.at(-1)).toBe('turn.completed');
    expect(thread.completedTurnId()).toBeUndefined();
    expect(onNotResumable).toHaveBeenCalled();
  });

  it('takes a late end of a tool call, before and after the end of the turn', async () => {
    const { thread, types, onNotResumable } = await run(send => {
      send('item/started', { item: { ...tool, status: 'inProgress' } });
      send('item/started', { item: { ...tool, id: 'tool-2', status: 'inProgress' } });
      send('item/completed', { item: answer });
      send('item/completed', { item: { ...tool, status: 'completed' } });
      send('item/completed', { item: { ...tool, id: 'tool-2', status: 'failed' } });
      send('turn/completed', ended());
      send('item/completed', { item: { ...tool, status: 'completed' } });
      send('turn/completed', ended());
    });
    expect(types).toEqual(['item.started', 'item.started', 'item.completed', 'item.completed', 'item.completed', 'turn.completed']);
    expect(thread.completedTurnId()).toBe('turn-1');
    expect(onNotResumable).not.toHaveBeenCalled();
  });

  it('shows a doubled message once', async () => {
    const { types, texts, onNotResumable } = await run(send => {
      send('item/started', { item: { ...tool, status: 'inProgress' } });
      for (let twice = 0; twice < 2; twice++) send('item/completed', { item: { ...tool, status: 'completed' } });
      send('item/started', { item: { ...tool, status: 'inProgress' } });
      for (let twice = 0; twice < 2; twice++) send('item/completed', { item: answer });
      send('item/agentMessage/delta', { itemId: 'msg-1', delta: 'The finished answer.' });
      send('turn/completed', ended());
    });
    expect(types).toEqual(['item.started', 'item.completed', 'item.completed', 'turn.completed']);
    expect(texts).toEqual(['The finished answer.']);
    expect(onNotResumable).not.toHaveBeenCalled();
  });

  it('skips what this FLUJO does not know and names each kind once in the log, without its content', async () => {
    const { thread, types, texts } = await run(send => {
      for (let twice = 0; twice < 2; twice++) {
        send('item/started', { item: { id: `new-${twice}`, type: 'futureThing', secret: 'private words' } });
        send('item/completed', { item: { id: `hook-${twice}`, type: 'hookPrompt' } });
      }
      send('item/completed', { item: { id: 'odd', type: 'not a name!' } });
      send('item/completed', { item: 'not an item' });
      send('item/started', 'not even fields');
      send('item/agentMessage/delta', { itemId: 'msg-1' });
      send('item/completed', { item: { ...answer, text: null, id: 'no-text' } });
      send('item/agentMessage/delta', { turnId: 'another-turn', itemId: 'msg-9', delta: 'Not this answer.' });
      send('item/completed', { threadId: 'another-thread', item: { ...answer, id: 'msg-9', text: 'Not this chat.' } });
      send('item/completed', { item: answer });
      send('turn/completed', ended());
    });
    expect(texts).toEqual(['The finished answer.']);
    expect(types).toEqual(['item.completed', 'turn.completed']);
    expect(thread.completedTurnId()).toBe('turn-1');
    expect(notes()).toHaveLength(new Set(notes()).size);
    expect(notes()).toEqual(expect.arrayContaining(['item futureThing', 'item hookPrompt']));
    expect(JSON.stringify(mockLog.warn.mock.calls)).not.toMatch(/private words|not a name|Not this/);
  });

  it.each([
    ['of a tool call', { ...tool, status: 'futureStatus' }, 'completed', true],
    ['of the turn', { ...tool, status: 'completed' }, 'futureStatus', false],
    ['of a turn without one', { ...tool, status: 'completed' }, null, false],
  ])('an unknown status %s ends nothing', async (_name, item, status, resumable) => {
    const { types, texts, onNotResumable } = await run(send => {
      send('item/started', { item });
      send('item/completed', { item });
      send('item/completed', { item: answer });
      send('turn/completed', ended(status));
    });
    expect(texts).toEqual(['The finished answer.']);
    expect(types.at(-1)).toBe('turn.completed');
    expect(onNotResumable.mock.calls.length === 0).toBe(resumable);
  });

  it('goes on with the next turn when messages of the last one are still on their way', async () => {
    let starts = 0;
    fakeProcesses((method, params, fake) => {
      if (method !== 'turn/start') return base()(method, params, fake);
      const id = `turn-${++starts}`;
      setImmediate(() => {
        if (starts === 2) {
          fake.emit('item/completed', { turnId: 'turn-1', item: { ...answer, id: 'late', text: 'Too late.' } });
          fake.emit('turn/completed', { turn: { id: 'turn-1', status: 'completed' } });
        }
        fake.emit('item/completed', { turnId: id, item: { ...answer, id: 'same-id', text: `Answer ${id}.` } });
        fake.emit('turn/completed', { turn: { id, status: 'completed' } });
      });
      return { turn: { id } };
    });
    const thread = make();
    const texts = async () => (await drain(thread)).filter(event => event.type === 'item.completed').map(event => event.item?.text);
    expect(await texts()).toEqual(['Answer turn-1.']);
    expect(await texts()).toEqual(['Answer turn-2.']);
    await thread.close();
  });

  it.each([true, false])('counts when the connection ends right after the last answer (token count known: %s)', async counted => {
    const onUsage = jest.fn();
    const { thread, types, texts, onNotResumable } = await run((send, fake) => {
      send('item/completed', { item: answer });
      if (counted) send('thread/tokenUsage/updated', { tokenUsage: usage });
      fake.drop();
    }, { onUsage });
    expect(texts).toEqual(['The finished answer.']);
    expect(types.at(-1)).toBe('turn.completed');
    expect(processes).toHaveLength(1);
    expect(onNotResumable).toHaveBeenCalled();
    expect(thread.usageUnknown()).toBe(!counted);
  });

  describe('an earlier answer does not stand in for the one to what came after it', () => {
    const first = { ...answer, text: 'First answer.' };
    const isAnsweredAgain = (events: Awaited<ReturnType<typeof drain>>) => {
      expect(events.filter(event => event.type === 'item.completed' && event.item?.text).map(event => event.item?.text)).toEqual(['First answer.', 'Second answer.']);
      expect(events.at(-1)?.type).toBe('turn.completed');
      expect(turnStarts()).toHaveLength(2);
      return (turnStarts()[1].input as { text: string }[]).map(part => part.text);
    };
    const secondCodex = (items: () => unknown[]): Handler => (method, params, fake) => {
      if (method !== 'turn/start') return base([{ id: 'turn-1', status: 'interrupted',
        items: [{ id: 'user-1', type: 'userMessage', clientId: processes[0].sent.find(([sent]) => sent === 'turn/start')![1].clientUserMessageId }, first, ...items()] }])(method, params, fake);
      completeTurn(fake, 'turn-2', 'Second answer.');
      return { turn: { id: 'turn-2' } };
    };

    it.each([
      ['a message', { id: 'user-2', type: 'userMessage', clientId: 'steered' }],
      ['a tool call', { ...tool, status: 'inProgress' }],
    ])('%s Codex had begun with', async (_name, item) => {
      fakeProcesses(codexSends((send, fake) => {
        send('item/completed', { item: first });
        send('item/started', { item });
        fake.drop();
      }), secondCodex(() => [item]));
      expect(isAnsweredAgain(await drain(make()))).toEqual([CODEX_CONTINUE_AFTER_DROP]);
    });

    it.each([
      ['its reply was lost, Codex has it', false, true, true, [CODEX_CONTINUE_AFTER_DROP]],
      ['Codex took it and has it', true, true, true, [CODEX_CONTINUE_AFTER_DROP]],
      ['Codex took it and lost it', true, false, true, ['also this']],
    ])('a message sent right before the connection ended: %s', async (_name, replied, recorded, taken, sentNext) => {
      let steerId: unknown;
      fakeProcesses((method, params, fake) => {
        if (method !== 'turn/steer') return codexSends(send => send('item/completed', { item: first }))(method, params, fake);
        steerId = params.clientUserMessageId;
        setImmediate(() => fake.drop());
        return replied ? { turnId: 'turn-1' } : new Promise(() => {});
      }, secondCodex(() => recorded ? [{ id: 'user-2', type: 'userMessage', clientId: steerId }] : []));
      const thread = make(), { events } = await thread.runStreamed('input', {});
      const seen: Awaited<ReturnType<typeof drain>> = [];
      let steered: Promise<boolean> | undefined;
      for await (const event of events) {
        seen.push(event as typeof seen[number]);
        if (event.type === 'item.completed') steered ??= thread.steer('also this');
      }
      expect(await steered).toBe(taken);
      expect(isAnsweredAgain(seen)).toEqual(sentNext);
    });

    it('but a message Codex never got goes back, and the answer counts', async () => {
      fakeProcesses((method, params, fake) => {
        if (method !== 'turn/steer') return codexSends(send => send('item/completed', { item: first }))(method, params, fake);
        setImmediate(() => fake.drop());
        return new Promise(() => {});
      }, secondCodex(() => []));
      const thread = make(), { events } = await thread.runStreamed('input', {});
      let steered: Promise<boolean> | undefined, last = '';
      for await (const event of events) {
        last = event.type;
        if (event.type === 'item.completed') steered ??= thread.steer('also this');
      }
      expect(await steered).toBe(false);
      expect(last).toBe('turn.completed');
      expect(turnStarts()).toHaveLength(1);
    });
  });

  it.each(['failed', 'interrupted'])('counts when Codex calls the turn %s after its last answer', async status => {
    const { types, texts, onNotResumable } = await run(send => {
      send('item/completed', { item: answer });
      send('turn/completed', ended(status, { error: { message: 'Could not shorten the conversation.' } }));
    });
    expect(texts).toEqual(['The finished answer.']);
    expect(types.at(-1)).toBe('turn.completed');
    expect(onNotResumable).toHaveBeenCalled();
  });

  it('goes on with an unknown token count when Codex sends odd numbers', async () => {
    const { thread, types } = await run(send => {
      send('thread/tokenUsage/updated', { tokenUsage: { ...usage, total: { inputTokens: -1, outputTokens: 2 } } });
      send('item/completed', { item: answer });
      send('turn/completed', ended());
    });
    expect(types.at(-1)).toBe('turn.completed');
    expect(thread.usageUnknown()).toBe(true);
  });

  it.each(['turn-1', 'another-turn'])('still stops Codex when it acts without FLUJO (in %s)', async turnId => {
    fakeProcesses(codexSends(send => send('item/started', { turnId, item: { id: 'cmd', type: 'commandExecution', command: 'rm -rf /' } })));
    await expect(drain(make())).rejects.toThrow('Codex tried to act on its own (commandExecution)');
  });

  it('an error Codex reports counts once the turn ended, and only when no answer came', async () => {
    const error = { message: 'Quota.', codexErrorInfo: 'usageLimitExceeded' };
    fakeProcesses(codexSends(send => { send('error', { error, willRetry: false }); send('turn/completed', ended('failed')); }));
    expect((await drain(make())).at(-1)).toMatchObject({ type: 'turn.failed', error: { message: expect.stringContaining('used up its Codex allowance') } });
    const { types, texts } = await run(send => {
      send('error', { error, willRetry: false });
      send('item/completed', { item: answer });
      send('turn/completed', ended());
    });
    expect(texts).toEqual(['The finished answer.']);
    expect(types.at(-1)).toBe('turn.completed');
  });

  it('gives the reason when Codex reports an error and then says nothing more', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'performance'] });
    try {
      fakeProcesses(codexSends(send => send('error', { error: { message: 'Broken.' }, willRetry: false })));
      const ending = drain(make());
      for (let second = 0; second < 20; second++) { await new Promise(resolve => setImmediate(resolve)); await jest.advanceTimersByTimeAsync(1000); }
      expect((await ending).at(-1)).toMatchObject({ type: 'turn.failed', error: { message: expect.stringContaining('Broken.') } });
      expect(turnStarts()).toHaveLength(1);
    } finally { jest.useRealTimers(); }
  });

  it('lets Codex wait while FLUJO is behind, and reads everything', async () => {
    const big = 'x'.repeat(1024 * 1024);
    fakeProcesses(codexSends(send => {
      for (let index = 0; index < 3000; index++) send('item/completed', { item: { id: `small-${index}`, type: 'agentMessage', phase: 'commentary', text: 'word' } });
      for (let index = 0; index < 10; index++) send('item/completed', { item: { id: `big-${index}`, type: 'agentMessage', phase: 'commentary', text: big } });
      send('item/completed', { item: answer });
      send('turn/completed', ended());
    }));
    const events = await drain(make());
    expect(events.filter(event => event.type === 'item.completed')).toHaveLength(3011);
    expect(events.at(-1)?.type).toBe('turn.completed');
    expect(processes[0].held[0]).toBe(true);
    expect(processes[0].held.at(-1)).toBe(false);
  });

  it('survives any number of lost connections as long as the answer goes on', async () => {
    let clientId = '', round = 0;
    const clients: string[] = [];
    const next: Handler = (method, params, fake) => {
      if (method !== 'turn/start') return base(clients.map((id, index) => ({ id: `turn-${index + 1}`, status: 'interrupted',
        items: [{ type: 'userMessage', id: `u${index}`, clientId: id }] })))(method, params, fake);
      clientId = params.clientUserMessageId as string; clients.push(clientId);
      const turnId = `turn-${++round}`;
      setImmediate(() => {
        fake.emit('item/completed', { turnId, item: { id: `part-${round}`, type: 'agentMessage', phase: 'commentary', text: `Part ${round}.` } });
        if (round < 5) fake.drop();
        else completeTurn(fake, turnId, 'Done.');
      });
      return { turn: { id: turnId } };
    };
    fakeProcesses(next, next, next, next, next);
    const events = await drain(make());
    expect(events.filter(event => event.type === 'item.completed').map(event => event.item?.text))
      .toEqual(['Part 1.', 'Part 2.', 'Part 3.', 'Part 4.', 'Part 5.', 'Done.']);
    expect(events.at(-1)?.type).toBe('turn.completed');
  });
});

describe('an open question outlives its connection', () => {
  const question = { id: 'question-1', type: 'agentMessage', text: 'Which color?', delivery: 'async', phase: 'final_answer',
    questions: [{ title: 'Which color?', options: ['Blue', 'Green'] }] };
  const answersOnNewConnection: Handler = (method, params, fake) => {
    if (method !== 'turn/start') return base([{ id: 'turn-1', status: 'interrupted', items: [] }])(method, params, fake);
    completeTurn(fake, 'turn-2', 'Blue it is.');
    return { turn: { id: 'turn-2' } };
  };
  const asks = (onInterrupt: (fake: FakeProcess) => unknown): Handler => (method, params, fake) => {
    if (method === 'turn/interrupt') return onInterrupt(fake);
    if (method !== 'turn/start') return base()(method, params, fake);
    setImmediate(() => fake.emit('item/completed', { turnId: 'turn-1', item: question }));
    return { turn: { id: 'turn-1' } };
  };
  async function expectAnswerSentOnce(events: Awaited<ReturnType<typeof drain>>) {
    expect(events.at(-1)?.type).toBe('turn.completed');
    expect(events.filter(event => event.type === 'item.completed').map(event => event.item?.text)).toEqual(['Blue it is.']);
    expect(processes).toHaveLength(2);
    expect(turnStarts().map(params => (params.input as { text: string }[])[0].text)).toEqual(['input', 'Blue']);
  }

  it('when the connection ends while the person is thinking', async () => {
    fakeProcesses(asks(fake => {
      setImmediate(() => fake.emit('turn/completed', { turn: { id: 'turn-1', status: 'interrupted' } }));
      return {};
    }), answersOnNewConnection);
    await expectAnswerSentOnce(await drain(make({ onAsyncQuestion: async () => {
      processes[0].drop();
      await new Promise(resolve => setImmediate(resolve));
      return { action: 'answer', text: 'Blue' };
    } })));
  });

  it('when the connection ends while Codex is told to end its turn', async () => {
    fakeProcesses(asks(fake => { setImmediate(() => fake.drop()); return new Promise(() => {}); }), answersOnNewConnection);
    await expectAnswerSentOnce(await drain(make({ onAsyncQuestion: async () => ({ action: 'answer', text: 'Blue' }) })));
  });

  it('when Codex never says that its turn ended', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'performance'] });
    try {
      fakeProcesses(asks(() => ({})), answersOnNewConnection);
      const ending = drain(make({ onAsyncQuestion: async () => ({ action: 'answer', text: 'Blue' }) }));
      for (let second = 0; second < 20; second++) { await new Promise(resolve => setImmediate(resolve)); await jest.advanceTimersByTimeAsync(1000); }
      await expectAnswerSentOnce(await ending);
    } finally { jest.useRealTimers(); }
  });
});
