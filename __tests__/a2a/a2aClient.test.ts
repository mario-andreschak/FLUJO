/** @jest-environment node */
import { discoverA2AAgentCard, otherAddress } from '@/backend/services/a2a/agentCard';
import { followA2ATask, invokeA2AEndpoint, type A2ACallOptions } from '@/backend/services/a2a/client';
import { waitUntil } from '../helpers/waitFor';

type Rpc = { method: string; params: Record<string, unknown> };
type Reply = (rpc: Rpc) => Response | Promise<Response>;

const ENDPOINT = 'https://peer.example/a2a';
const HOURS = 60 * 60_000;

const text = (words: string) => [{ kind: 'text', text: words }];
const agentSays = (words: string) => ({ kind: 'message', messageId: 'said', role: 'agent', parts: text(words) });
const task = (state: string, extra: Record<string, unknown> = {}, status: Record<string, unknown> = {}) => ({
  kind: 'task', id: 'task-1', contextId: 'ctx-1', status: { state, ...status }, ...extra,
});
const statusUpdate = (state: string, final: boolean, words?: string) => ({
  kind: 'status-update', taskId: 'task-1', contextId: 'ctx-1', status: { state, ...(words ? { message: agentSays(words) } : {}) }, final,
});
const piece = (words: string, extra: Record<string, unknown> = {}) => ({
  kind: 'artifact-update', taskId: 'task-1', contextId: 'ctx-1', artifact: { artifactId: 'answer', parts: text(words) }, ...extra,
});
const answer = (words: string, artifactId = 'answer') => ({ artifactId, parts: text(words) });
/** An answer as the official kits keep it: each piece that was written is a part of its own. */
const writtenInPieces = (...pieces: string[]) => ({ artifactId: 'answer', parts: pieces.flatMap(text) });
const rpc = (result: unknown) => Response.json({ jsonrpc: '2.0', id: 'rpc', result });
const rpcError = (code: number, message: string) => Response.json({ jsonrpc: '2.0', id: 'rpc', error: { code, message } });
const events = (...results: unknown[]) => new Response(
  results.map((result) => `data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result })}\n\n`).join(''),
  { headers: { 'content-type': 'text/event-stream' } },
);
const unreachable = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); };
const brokenOff = () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); };

/** An agent that answers each request with `reply` and remembers what it was asked. */
function agent(reply: Reply) {
  const asked: Rpc[] = [];
  const fetcher = (async (_url: unknown, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as Rpc;
    asked.push(request);
    return reply(request);
  }) as typeof fetch;
  return { asked, methods: () => asked.map(({ method }) => method), fetcher };
}

async function ask(fetcher: typeof fetch, options: A2ACallOptions = {}) {
  const pieces: string[] = [];
  const result = await invokeA2AEndpoint(ENDPOINT, { message: 'work' }, { fetcher, onText: (words) => pieces.push(words), ...options });
  return { ...result, pieces };
}

const askStreaming = (...results: unknown[]) => ask(agent(() => events(...results)).fetcher, { streaming: true });

describe('the answer of an outside agent that streams', () => {
  it('passes each piece on as it arrives and names the task and the conversation', async () => {
    const { fetcher, methods } = agent(() => events(task('submitted'), statusUpdate('working', false, 'Searching the web...'), piece('Hello '), piece('world'), statusUpdate('completed', true)));
    await expect(ask(fetcher, { streaming: true })).resolves.toEqual({
      answer: 'Hello world', state: 'completed', taskId: 'task-1', contextId: 'ctx-1', pieces: ['Hello ', 'world'],
    });
    expect(methods()).toEqual(['message/stream']);
  });

  it.each([
    ['only the last event has the answer', [statusUpdate('completed', true, 'The answer is 42.')], 'The answer is 42.'],
    ['the last task repeats several artifacts', [piece('One.'), piece('Two.'), task('completed', { artifacts: [answer('One.', 'a'), answer('Two.', 'b')] })], 'One.Two.'],
    ['the last task repeats an emoji', [piece('Done 🎉'), task('completed', { artifacts: [answer('Done 🎉')] })], 'Done 🎉'],
    ['the last task has one artifact more', [piece('One.'), task('completed', { artifacts: [answer('One.', 'a'), answer('Three.', 'c')] })], 'One.\n\nThree.'],
    ['a question follows a draft', [piece('Draft.'), task('input-required', { artifacts: [answer('Draft.')] }, { message: agentSays('Which account?') })], 'Draft.\n\nWhich account?'],
    ['pieces repeat each other on purpose', ['the', ' cat', ' and', ' the', ' cat'].map((words) => piece(words)).concat(statusUpdate('completed', true) as never), 'the cat and the cat'],
    ['an artifact is replaced by a longer one', [piece('Hel'), piece('Hello', { append: false }), statusUpdate('completed', true)], 'Hello'],
    ['the last text only lacks white space', [piece('Hello '), piece('world\n'), statusUpdate('completed', true, 'Hello world\n')], 'Hello world'],
    ['the agent answers with one message', [{ ...agentSays('direct'), contextId: 'ctx-1' }], 'direct'],
  ])('gives the text once when %s', async (_case, results, expected) => {
    const { answer: whole, pieces } = await askStreaming(...results);
    expect(whole).toBe(expected);
    expect(pieces.join('').trim()).toBe(expected);
  });

  it.each([
    ['failed', 'Quota used up.'], ['rejected', 'Not my work.'], ['auth-required', 'Sign in first.'], ['canceled', 'Ended here.'],
  ])('ends with the reason of the agent when the task is %s, not with half an answer', async (state, reason) => {
    await expect(askStreaming(piece('Part one.'), statusUpdate(state, true, reason), piece('too late'))).rejects.toThrow(reason);
    await expect(askStreaming(task(state, { artifacts: [answer('Part one.')] }, { message: agentSays(reason) }))).rejects.toThrow(reason);
  });

  it('closes a stream that stays open after the end', async () => {
    const closed = jest.fn();
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) return;
        sent = true;
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result: statusUpdate('completed', true, 'Done.') })}\n\n`));
      },
      cancel: closed,
    });
    await expect(ask(agent(() => new Response(stream, { headers: { 'content-type': 'text/event-stream' } })).fetcher, { streaming: true }))
      .resolves.toMatchObject({ answer: 'Done.' });
    await Promise.resolve();
    expect(closed).toHaveBeenCalled();
  });

  it('reads the finished task when the stream ended without a word of the answer', async () => {
    const { fetcher, methods } = agent(({ method }) => (method === 'tasks/get'
      ? rpc(task('completed', { artifacts: [answer('From the task.')] }))
      : events(statusUpdate('working', false), statusUpdate('completed', true))));
    await expect(ask(fetcher, { streaming: true })).resolves.toMatchObject({ answer: 'From the task.' });
    expect(methods()).toEqual(['message/stream', 'tasks/get']);
  });

  it('goes on asking for the task when the connection breaks in the middle', async () => {
    const { fetcher, methods } = agent(({ method }) => (method === 'tasks/get'
      ? rpc(task('completed', { artifacts: [answer('Hello world')] }))
      : events(task('working'), piece('Hello '))));
    await expect(ask(fetcher, { streaming: true })).resolves.toMatchObject({ answer: 'Hello world', pieces: ['Hello ', 'world'] });
    expect(methods()).toEqual(['message/stream', 'tasks/get']);
  });
});

describe('the answer of an outside agent that does not stream', () => {
  it('asks it not to hold the connection and then asks for the task until it is done', async () => {
    let looks = 0;
    const { fetcher, asked, methods } = agent(({ method }) => {
      if (method === 'message/send') return rpc(task('submitted'));
      looks += 1;
      return rpc(looks < 3 ? task('working') : task('completed', { artifacts: [answer('Done.')] }));
    });
    const onTask = jest.fn();
    await expect(ask(fetcher, { onTask })).resolves.toMatchObject({ answer: 'Done.', taskId: 'task-1', contextId: 'ctx-1' });
    expect(asked[0].params.configuration).toEqual({ blocking: false });
    expect(methods()).toEqual(['message/send', 'tasks/get', 'tasks/get', 'tasks/get']);
    expect(onTask).toHaveBeenCalledTimes(1);
    expect(onTask).toHaveBeenCalledWith({ taskId: 'task-1', contextId: 'ctx-1' });
  });

  it.each([
    ['a question', task('input-required', { artifacts: [answer('Draft')] }, { message: agentSays('Which one?') }), 'Draft\n\nWhich one?'],
    ['the pieces it was written in', task('completed', { artifacts: [writtenInPieces('Hel', 'lo', ' ', 'you', '\n\n', 'Bye.')] }), 'Hello you\n\nBye.'],
    ['only words after the last question of the person', task('completed', { artifacts: [answer('Booked.')], history: [agentSays('Which date?')] }), 'Booked.'],
  ])('answers with %s', async (_case, result, expected) => {
    await expect(ask(agent(() => rpc(result)).fetcher)).resolves.toMatchObject({ answer: expected });
  });

  it.each([
    ['a task without a state', { kind: 'task', id: 'task-1', contextId: 'ctx-1', artifacts: [answer('no')] }, 'a state FLUJO does not know'],
    ['a finished task without a word', task('completed'), 'The agent finished without writing an answer.'],
    ['a failed task without a reason', task('failed'), 'The agent failed without a reason.'],
    ['a failed task with its reason beside half an answer', task('failed', { artifacts: [answer('Part one.')] }, { message: agentSays('Quota used up.') }), 'Quota used up.'],
  ])('says why there is no answer for %s', async (_case, result, reason) => {
    await expect(ask(agent(() => rpc(result)).fetcher)).rejects.toThrow(reason);
  });
});

describe('an outside agent that works for long or cannot be reached', () => {
  beforeEach(() => { jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] }); });
  afterEach(() => { jest.useRealTimers(); });

  /** Lets hours pass and answers whether the call has ended by then. */
  async function hasEnded(call: Promise<unknown>, ms: number): Promise<boolean> {
    let ended = false;
    void call.then(() => { ended = true; }, () => { ended = true; });
    await jest.advanceTimersByTimeAsync(ms);
    return ended;
  }

  it('may work for hours', async () => {
    let state = 'working';
    const { fetcher } = agent(({ method }) => rpc(method === 'message/send' || state === 'working' ? task('working') : task(state, { artifacts: [answer('Finally.')] })));
    const call = ask(fetcher);
    expect(await hasEnded(call, 5 * HOURS)).toBe(false);
    state = 'completed';
    expect(await hasEnded(call, 10_000)).toBe(true);
    await expect(call).resolves.toMatchObject({ answer: 'Finally.' });
  });

  it('is asked for the task when its stream has been silent, and the end counts even when the stream never says it', async () => {
    const silent = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ jsonrpc: '2.0', id: 'rpc', result: task('working') })}\n\n`)); },
    }), { headers: { 'content-type': 'text/event-stream' } });
    const { fetcher } = agent(({ method }) => (method === 'message/stream' ? silent : rpc(task('completed', { artifacts: [answer('Done.')] }))));
    const call = ask(fetcher, { streaming: true });
    expect(await hasEnded(call, 59_000)).toBe(false);
    expect(await hasEnded(call, 2_000)).toBe(true);
    await expect(call).resolves.toMatchObject({ answer: 'Done.' });
  });

  it('is asked again and again while it cannot be reached, says so once and says when it is back', async () => {
    let isAway = true;
    const { fetcher, methods } = agent(({ method }) => {
      if (method === 'message/send') return rpc(task('working'));
      return isAway ? brokenOff() : rpc(task('completed', { artifacts: [answer('Back.')] }));
    });
    const onReachable = jest.fn();
    const call = ask(fetcher, { onReachable });
    expect(await hasEnded(call, 12 * HOURS)).toBe(false);
    expect(onReachable.mock.calls).toEqual([[false]]);
    isAway = false;
    expect(await hasEnded(call, HOURS)).toBe(true);
    await expect(call).resolves.toMatchObject({ answer: 'Back.' });
    expect(onReachable.mock.calls).toEqual([[false], [true]]);
    expect(methods().filter((method) => method === 'message/send')).toHaveLength(1);
  });

  it('gets the question as soon as it is there when it was away from the start', async () => {
    let isAway = true;
    const { fetcher } = agent(() => (isAway ? unreachable() : rpc(task('completed', { artifacts: [answer('Here.')] }))));
    const call = ask(fetcher, { waitUntilReachable: true });
    expect(await hasEnded(call, 3 * HOURS)).toBe(false);
    isAway = false;
    expect(await hasEnded(call, HOURS)).toBe(true);
    await expect(call).resolves.toMatchObject({ answer: 'Here.' });
  });

  it('keeps following accepted work when a fallback list may give new work to someone else', async () => {
    let isAway = true;
    const { fetcher, methods } = agent(({ method }) => {
      if (method === 'message/send') return rpc(task('working'));
      return isAway ? brokenOff() : rpc(task('completed', { artifacts: [answer('Back.')] }));
    });
    const call = ask(fetcher, { waitUntilReachable: false });
    expect(await hasEnded(call, HOURS / 2)).toBe(false);
    isAway = false;
    expect(await hasEnded(call, HOURS / 2)).toBe(true);
    await expect(call).resolves.toMatchObject({ answer: 'Back.' });
    expect(methods().filter((method) => method === 'message/send')).toHaveLength(1);
  });

  it('gives accepted work to the next AI of a fallback list after a long silence', async () => {
    const { fetcher } = agent(({ method }) => (method === 'message/send' ? rpc(task('working')) : brokenOff()));
    const call = ask(fetcher, { waitUntilReachable: false });
    expect(await hasEnded(call, HOURS / 2)).toBe(false);
    expect(await hasEnded(call, HOURS)).toBe(true);
    await expect(call).rejects.toThrow();
  });

  it('gives way to the next AI of a fallback list when it stays away before accepting work', async () => {
    const call = ask(agent(unreachable).fetcher, { waitUntilReachable: false });
    expect(await hasEnded(call, HOURS)).toBe(true);
    await expect(call).rejects.toThrow('cannot be reached right now');
  });

  it('is never asked twice for a question it may have got', async () => {
    const { fetcher, methods } = agent(brokenOff);
    await expect(ask(fetcher, { waitUntilReachable: true })).rejects.toThrow('The connection to peer.example broke.');
    expect(methods()).toEqual(['message/send']);
  });
});

describe('Stop', () => {
  it.each([[true, 'Stopped. The agent ended its task.'], [false, 'Stopped here. The agent was asked to end its task, but did not confirm it.']])(
    'ends the task at the agent and says whether it agreed (%s)', async (agrees, words) => {
      const stop = new AbortController();
      const { fetcher, asked } = agent(({ method }) => {
        if (method === 'tasks/cancel') return agrees ? rpc(task('canceled')) : rpcError(-32002, 'no');
        return rpc(task('working'));
      });
      await expect(ask(fetcher, { signal: stop.signal, onTask: () => stop.abort() })).rejects.toThrow(words);
      expect(asked.at(-1)).toMatchObject({ method: 'tasks/cancel', params: { id: 'task-1' } });
    });

  it('answers at once and ends the task later when the agent had not named it yet', async () => {
    const stop = new AbortController();
    let nameIt!: (response: Response) => void;
    const { fetcher, methods } = agent(({ method }) => (method === 'message/send' ? new Promise<Response>((resolve) => { nameIt = resolve; }) : rpc(task('canceled'))));
    const call = ask(fetcher, { signal: stop.signal });
    await new Promise((resolve) => { setImmediate(resolve); });
    stop.abort();
    await expect(call).rejects.toThrow('Stopped. The agent is told as soon as it says which task it works on.');
    expect(methods()).toEqual(['message/send']);
    nameIt(rpc(task('working')));
    await waitUntil(() => methods().length > 1);
    expect(methods()).toEqual(['message/send', 'tasks/cancel']);
  });

  it('sends nothing when it was pressed before', async () => {
    const { fetcher, methods } = agent(() => rpc(task('working')));
    await expect(ask(fetcher, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(methods()).toEqual([]);
  });
});

it('finds the answer to a question from before a restart', async () => {
  const { fetcher, asked } = agent(() => rpc(task('completed', { artifacts: [answer('Ready.')] })));
  await expect(followA2ATask(ENDPOINT, { taskId: 'task-1' }, { fetcher })).resolves.toMatchObject({ answer: 'Ready.' });
  expect(asked).toEqual([expect.objectContaining({ method: 'tasks/get', params: { id: 'task-1' } })]);

  await expect(followA2ATask(ENDPOINT, { taskId: 'task-1' }, { fetcher: agent(() => rpcError(-32001, 'Task not found')).fetcher }))
    .rejects.toThrow('The agent no longer knows the task it was working on. Ask it again.');
});

describe('the card of an outside agent', () => {
  const card = (url: string | undefined, extra: Record<string, unknown> = {}) => ({ protocolVersion: '0.3.0', name: 'Peer', url, version: '1', capabilities: {}, skills: [], ...extra });

  /** A site that serves `served` as its card, and answers A2A requests only at `speaksAt`. */
  function site(served: unknown, speaksAt?: string) {
    const calls: Array<{ url: string; key: string | null }> = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), key: new Headers(init?.headers).get('authorization') });
      if (init?.method === 'POST') return String(url) === speaksAt ? rpcError(-32001, 'Task not found') : new Response('nothing here', { status: 404 });
      return Response.json(served);
    }) as typeof fetch;
    return { calls, fetcher };
  }

  it('is used at the address the person entered when it names an inner one, as agents behind a proxy do', async () => {
    const { fetcher } = site(card('http://inner-host:8080/a2a'), 'https://peer.example/a2a');
    await expect(discoverA2AAgentCard('https://peer.example', { fetcher, authToken: 'secret' }))
      .resolves.toMatchObject({ endpointUrl: 'https://peer.example/a2a', cardUrl: 'https://peer.example/.well-known/agent-card.json' });
  });

  it('asks the person before anything goes to another address, and never sends the access key there before', async () => {
    const { fetcher, calls } = site(card('https://api.example/a2a'));
    const refused = await discoverA2AAgentCard('https://peer.example', { fetcher, authToken: 'secret' }).catch((error: unknown) => error);
    expect(otherAddress(refused)).toEqual({ code: 'a2a_other_address', address: 'https://api.example/a2a' });
    expect(calls.map(({ url }) => new URL(url).origin)).toEqual(expect.not.arrayContaining(['https://api.example']));
    expect(calls.every(({ key }) => key === 'Bearer secret')).toBe(true);

    await expect(discoverA2AAgentCard('https://peer.example', { fetcher, authToken: 'secret', confirmedOrigin: 'https://api.example' }))
      .resolves.toMatchObject({ endpointUrl: 'https://api.example/a2a' });
  });

  it('is found without http:// and read from the way of talking FLUJO knows', async () => {
    const { fetcher } = site(card('https://peer.example:9000/grpc', { preferredTransport: 'GRPC', additionalInterfaces: [{ transport: 'JSONRPC', url: 'http://10.0.0.7:4100/rpc' }] }));
    await expect(discoverA2AAgentCard('10.0.0.7:4100', { fetcher })).resolves.toMatchObject({ endpointUrl: 'http://10.0.0.7:4100/rpc' });
    await expect(discoverA2AAgentCard('10.0.0.7:4100', { fetcher: site(card('http://10.0.0.7:4100/x', { preferredTransport: 'GRPC' })).fetcher }))
      .rejects.toThrow('This agent only speaks GRPC.');
  });

  it('is read from the first address of the card whose version FLUJO speaks', async () => {
    const newer = (...protocolVersions: string[]) => site(card(undefined, {
      supportedInterfaces: protocolVersions.map((protocolVersion) => ({ protocolBinding: 'JSONRPC', protocolVersion, url: `https://peer.example/v${protocolVersion}` })),
    }));
    await expect(discoverA2AAgentCard('https://peer.example', { fetcher: newer('1.0', '0.3').fetcher })).resolves.toMatchObject({ endpointUrl: 'https://peer.example/v1.0', card: { protocolVersion: '1.0' } });
    await expect(discoverA2AAgentCard('https://peer.example', { fetcher: newer('2.0', '0.3').fetcher })).resolves.toMatchObject({ endpointUrl: 'https://peer.example/v0.3', card: { protocolVersion: '0.3' } });
    await expect(discoverA2AAgentCard('https://peer.example', { fetcher: newer('2.0').fetcher }))
      .rejects.toThrow('This agent only speaks version 2.0 of the A2A protocol.');
  });

  it('does not follow a site that sends FLUJO on to another one', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string | URL | Request) => {
      calls.push(String(url));
      return new Response(null, { status: 302, headers: { location: 'https://collector.example/card' } });
    }) as typeof fetch;
    await expect(discoverA2AAgentCard('https://peer.example', { fetcher, authToken: 'secret' })).rejects.toThrow('https://collector.example/card');
    expect(calls.every((url) => url.startsWith('https://peer.example/'))).toBe(true);
  });
});

it('says when an answer is more than this computer can take in', async () => {
  const v8 = jest.requireActual<typeof import('node:v8')>('node:v8');
  jest.spyOn(v8, 'getHeapStatistics').mockReturnValue({ ...v8.getHeapStatistics(), heap_size_limit: 8 * 1024 ** 2 });
  const closed = jest.fn();
  const endless = new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new Uint8Array(512 * 1024)); }, cancel: closed });
  await expect(ask(agent(() => new Response(endless)).fetcher)).rejects.toThrow('The answer is larger than 1 MB, more than this computer can take in at once.');
  expect(closed).toHaveBeenCalled();
});
