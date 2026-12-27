/**
 * A tool call may take as long as it needs while its server shows life. It ends
 * when the server is gone, or after a very long silence without any answer.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { SdkError, SdkErrorCode } from '@modelcontextprotocol/client';

jest.mock('@/backend/utils/resolveGlobalVars', () => ({ resolveGlobalVars: jest.fn(async (value: unknown) => value) }));
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => [{ name: 'srv', transport: 'streamable', serverUrl: 'https://life.example.test/mcp', disabled: false }]),
}));

import { callTool, type ToolCallProgress } from '@/backend/services/mcp/tools';

const MINUTE = 60_000;

/** A tool call nobody answers, on a server that answers pings as told. */
function silentCall(ping: () => Promise<unknown>, stop?: AbortSignal) {
  const pings = jest.fn(ping);
  let progress!: (update: ToolCallProgress) => void;
  const client = {
    ping: pings,
    callTool: (_params: unknown, _schema: unknown, options: { signal: AbortSignal; onprogress: typeof progress }) => {
      progress = options.onprogress;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('The operation was aborted')));
      });
    },
  } as unknown as Client;
  let result: Awaited<ReturnType<typeof callTool>> | undefined;
  void callTool(client, 'srv', 'demo', {}, undefined, undefined, stop).then((value) => { result = value; });
  return { pings, result: () => result, progress: () => progress({ progress: 1 }) };
}

const lost = async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }); };
const silent = async () => { throw new McpError(ErrorCode.RequestTimeout, 'Request timed out'); };

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it.each<[string, () => Promise<unknown>]>([
  ['answers', async () => ({})],
  ['does not know the question', async () => { throw new McpError(ErrorCode.MethodNotFound, 'Method not found'); }],
  ['speaks a version without the question', async () => { throw new Error('ping is not supported by this protocol version'); }],
])('waits for days on a server that %s, and Stop still ends the call', async (_name, ping) => {
  const stop = new AbortController();
  const call = silentCall(ping, stop.signal);
  await jest.advanceTimersByTimeAsync(3 * 24 * 60 * MINUTE);
  expect(call.result()).toBeUndefined();
  stop.abort();
  await jest.advanceTimersByTimeAsync(0);
  expect(call.result()).toMatchObject({ success: false, errorType: 'cancelled' });
  expect(jest.getTimerCount()).toBe(0);
});

it('ends a call whose server is gone after a few checks and says that the outcome is unknown', async () => {
  const call = silentCall(lost);
  await jest.advanceTimersByTimeAsync(2 * MINUTE);
  expect(call.result()).toBeUndefined();
  await jest.advanceTimersByTimeAsync(MINUTE);
  expect(call.result()).toMatchObject({ success: false, errorType: 'server-gone', statusCode: 504 });
  expect(call.result()!.error).toContain('"srv" no longer answers');
  expect(call.result()!.error).toContain('the outcome is unknown');
});

it('gives a server that is busy with its tool an hour of silence, and starts again at any progress', async () => {
  const call = silentCall(silent);
  await jest.advanceTimersByTimeAsync(50 * MINUTE);
  call.progress();
  await jest.advanceTimersByTimeAsync(50 * MINUTE);
  expect(call.result()).toBeUndefined();
  await jest.advanceTimersByTimeAsync(12 * MINUTE);
  expect(call.result()).toMatchObject({ errorType: 'server-gone' });
});

const failsWith = (error: Error) => callTool({ callTool: async () => { throw error; }, ping: async () => ({}) } as unknown as Client, 'srv', 'demo', {});
const onTheWay = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

it.each<[string, Error]>([
  ['the older SDK says so', McpError.fromError(ErrorCode.ConnectionClosed, 'Connection closed')],
  ['the newer SDK says so', new SdkError(SdkErrorCode.ConnectionClosed, 'Connection closed')],
  ['the network says so', onTheWay('ECONNRESET')],
])('says that the outcome is unknown when the connection broke while the tool worked: %s', async (_name, error) => {
  const result = await failsWith(error);
  expect(result).toMatchObject({ success: false, errorType: 'server-gone', statusCode: 504 });
  expect(result.error).toContain('The connection to "srv" broke while this tool call ran');
  expect(result.error).toContain('the outcome is unknown');
});

it.each<[string, Error, string]>([
  ['a call that never got there', onTheWay('ECONNREFUSED'), 'fetch failed'],
  ['a refusal of the server itself', new McpError(-32000, 'The folder is not there'), 'The folder is not there'],
])('says nothing of an unknown outcome after %s', async (_name, error, words) => {
  const result = await failsWith(error);
  expect(result.error).toContain(words);
  expect(result.error).not.toContain('the outcome is unknown');
});
