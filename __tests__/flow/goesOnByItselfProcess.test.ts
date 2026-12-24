/**
 * FLUJO is killed at random moments of chats that read, send and let a helper send, and starts again: nothing is sent
 * twice, no result and no answer is lost, and every chat comes to its end (docs/architecture/goes-on-by-itself.md).
 * GOES_ON_KILLS says how often, for a longer run.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { waitUntil } from '../helpers/waitFor';

const KILLS = Number(process.env.GOES_ON_KILLS ?? 12);
const CHATS = 3;
jest.setTimeout(60_000 + KILLS * 15_000);

type Call = { name: string; key?: string; task?: string };
interface Wire { role: string; content?: unknown; tool_call_id?: string; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
interface SeenChat {
  status: string; listed: string; parent?: string; error?: string;
  matters: Array<{ id: string; kind: string; actions: string[]; options: { arguments?: string } }>;
  messages: Array<{ id: string; role: string; content: unknown; calls?: Array<[string, string, string]>; call?: string; flujoNotice?: string }>;
}
type Report = { seen?: Record<string, SeenChat>; started?: true; failed?: string; answered?: string; outcome?: string };

const reads = (key: string): Call => ({ name: 'read_it', key });
const sends = (key: string): Call => ({ name: 'send_it', key });
/** What the AI does for a chat, round by round. */
const plans: Record<string, (chat: string) => Call[][]> = {
  worker: (chat) => [
    [reads(`${chat}/a`)], [sends(`${chat}/1`)], [reads(`${chat}/b`), sends(`${chat}/2`)], [sends(`${chat}/3`), sends(`${chat}/4`)],
    [{ name: 'call_subflow_helper_step', key: `${chat}/helped`, task: `Help ${chat}.` }], [sends(`${chat}/5`)],
  ],
  helper: (chat) => [[reads(`${chat}/c`)], [sends(`${chat}/6`)], [sends(`${chat}/7`), reads(`${chat}/d`)]],
};

/** The AI looks at its talk: what has a result is done, the person's word counts, and everything else is asked for again. */
function nextOf(messages: Wire[]): Call[] | string {
  const told = JSON.stringify(messages);
  const helper = told.includes('You are the helper.');
  const chat = /(?:Work on|Help) (chat-\d+)\./.exec(told)![1];
  const keys = new Map(messages.flatMap(({ tool_calls: calls = [] }) => calls.map(({ id, function: { arguments: args } }) => {
    const { key, task } = JSON.parse(args) as Call;
    return [id, key ?? (task && `${chat}/helped`)] as const;
  })));
  const isDone = ({ key }: Call) => messages.some(({ role, content, tool_call_id: call }) => role === 'tool' && keys.get(call!) === key
    && (new RegExp(`(sent|read|helped) ${key}`).test(String(JSON.stringify(content))) || String(JSON.stringify(content)).includes('The person says that it happened')));
  const round = plans[helper ? 'helper' : 'worker'](chat).find((calls) => !calls.every(isDone));
  return round ? round.filter((call) => !isDone(call)) : helper ? `helped ${chat}/helped` : `Everything of ${chat} is done.`;
}

let turn = 0;
interface Asked { stream?: boolean; messages: Wire[]; tools?: Array<{ function: { name: string } }> }
async function answerAsAi(response: ServerResponse, body: Asked): Promise<void> {
  const next = nextOf(body.messages);
  const offered = (name: string) => body.tools!.find((tool) => tool.function.name.includes(name))!.function.name;
  turn += 1;
  const calls = typeof next === 'string' ? undefined : next.map(({ name, key, task }, index) => ({
    id: `call_${turn}_${index}`, index, type: 'function', function: { name: offered(name), arguments: JSON.stringify(task ? { task } : { key }) },
  }));
  const message = { role: 'assistant', content: calls ? null : next, ...(calls ? { tool_calls: calls } : {}) };
  const answer = { id: 'answer', created: 1, model: 'played' };
  const reason = calls ? 'tool_calls' : 'stop';
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 40));
  if (!body.stream) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ...answer, object: 'chat.completion', choices: [{ index: 0, finish_reason: reason, message }] }));
    return;
  }
  const part = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({ ...answer, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.write(part(message, null));
  await new Promise((resolve) => setTimeout(resolve, Math.random() * 20));
  response.end(`${part({}, reason)}data: [DONE]\n\n`);
}

let ai: Server;
let aiAddress: string;
let folder: string;
let effects: string;
const running = new Set<ChildProcess>();

beforeAll(async () => {
  ai = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part as Buffer);
    await answerAsAi(response, JSON.parse(Buffer.concat(parts).toString('utf8'))).catch(() => response.destroy());
  });
  await new Promise<void>((resolve) => ai.listen(0, '127.0.0.1', resolve));
  aiAddress = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;
});
beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-goes-on-'));
  effects = path.join(folder, 'effects.txt');
  await fs.writeFile(effects, '');
  await fs.mkdir(path.join(folder, 'home'));
});
afterEach(async () => {
  for (const child of running) await kill(child);
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
afterAll(async () => {
  ai.closeAllConnections();
  await new Promise<void>((resolve) => ai.close(() => resolve()));
});

async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
  }
  running.delete(child);
}

function startFlujo(chats: string[]) {
  const home = path.join(folder, 'home');
  const child = spawn(process.execPath, [path.resolve(__dirname, 'fixtures/goesOnProcess.cjs'), aiAddress, ...chats], {
    cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_PATH: process.env.NODE_PATH,
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, NODE_ENV: 'test',
      FLUJO_TEST_COMPILED_SOURCES: process.env.FLUJO_TEST_COMPILED_SOURCES, FLUJO_DATA_DIR: folder, EFFECTS: effects, TOOL_MS: '60',
    },
  });
  running.add(child);
  let output = '';
  child.stdout!.on('data', (part) => { output += String(part); });
  child.stderr!.on('data', (part) => { output += String(part); });
  const flujo = { child, started: false, seen: {} as Record<string, SeenChat>, failed: undefined as string | undefined, output: () => output };
  child.on('message', (report: Report) => {
    if (report.failed) flujo.failed = report.failed;
    if (report.started) flujo.started = true;
    if (report.seen) flujo.seen = report.seen;
  });
  return flujo;
}

const sentKeys = async () => (await fs.readFile(effects, 'utf8')).split('\n').filter((line) => line.startsWith('send_it ')).map((line) => line.slice(8));

/** The person looks where it should have happened and says what they see. */
async function answerAsPerson({ child, seen }: ReturnType<typeof startFlujo>, given: Set<string>, story: string[]): Promise<void> {
  const done = await sentKeys();
  for (const { matters } of Object.values(seen)) {
    for (const { id, kind, actions, options } of matters) {
      if (kind !== 'decision') throw new Error(`Asked for something else: ${JSON.stringify({ id, kind, actions, options })}\n${story.join('\n')}\n${digest(seen)}`);
      expect(actions).toEqual(['happened', 'again', 'stop']);
      if (given.has(id)) continue;
      given.add(id);
      const { key } = JSON.parse(options.arguments!) as Call;
      const action = done.includes(key!) ? 'happened' : 'again';
      story.push(`${action} ${key} ${id}`);
      child.send({ id, action });
    }
  }
}

const digest = (seen: Record<string, SeenChat>) => Object.entries(seen).map(([chat, { status, listed, error, matters, messages }]) => [
  `${chat} ${status}/${listed} ${error ?? ''} asks ${JSON.stringify(matters)}`,
  ...messages.map(({ id, role, content, calls, call, flujoNotice }) => `  ${id.slice(0, 8)} ${role} ${flujoNotice ?? ''} ${call ?? ''} ${JSON.stringify(calls ?? content)?.slice(0, 160)}`),
].join('\n')).join('\n');

it(`does nothing twice and loses nothing, however often it is killed`, async () => {
  const chats = Array.from({ length: CHATS }, (_, index) => `chat-${index + 1}`);
  const known = new Map<string, Map<string, SeenChat['messages'][number]>>();
  let round = 0;
  let kills = 0;
  while (kills < KILLS) {
    round += 1;
    const names = chats.map((chat) => `${chat}${round}`);
    const story: string[] = [];
    let last: Record<string, SeenChat> = {};
    const isDone = (seen: Record<string, SeenChat>) => names.every((chat) => seen[chat]?.status === 'completed');
    for (let done = false; !done;) {
      const flujo = startFlujo(names);
      const given = new Set<string>();
      const problem = () => flujo.failed ?? (flujo.child.exitCode !== null ? flujo.output() : undefined);
      await waitUntil(() => flujo.started || problem() !== undefined, { waitingFor: 'FLUJO to start', timeoutMs: 60_000 });
      const life = Date.now() + (kills < KILLS ? Math.random() * 1_200 : Infinity);
      const stuckAt = Date.now() + 60_000;
      while (Date.now() < life && !done) {
        expect(problem()).toBeUndefined();
        if (Date.now() > stuckAt) throw new Error(`Nothing goes on any more after ${kills} kills:\n${digest(flujo.seen)}\n${flujo.output().slice(-6_000)}`);
        await answerAsPerson(flujo, given, story);
        for (const [chat, { messages, status, error }] of Object.entries(flujo.seen)) {
          expect({ chat, status, error }).not.toMatchObject({ status: 'error' });
          const now = new Map(messages.map((message) => [message.id, message]));
          const lost = [...known.get(chat)?.values() ?? []].filter(({ id }) => !now.has(id));
          if (lost.length > 0) throw new Error(`Lost in ${chat} after ${kills} kills: ${JSON.stringify(lost)}\n${digest(flujo.seen)}\n${story.join('\n')}\n${flujo.output().slice(-6_000)}`);
          known.set(chat, now);
        }
        done = isDone(flujo.seen);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      if (done) {
        for (const chat of names) {
          const { messages, listed } = flujo.seen[chat];
          expect(listed).toBe('completed');
          expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: `Everything of ${chat} is done.` });
          const calls = messages.flatMap(({ calls: each = [] }) => each.map(([id]) => id));
          expect(messages.flatMap(({ call }) => call ? [call] : []).sort()).toEqual(calls.sort());
        }
      } else kills += 1;
      last = flujo.seen;
      await kill(flujo.child);
      story.push(`killed after ${(await sentKeys()).at(-1)}`);
    }
    const sent = await sentKeys();
    const twice = sent.filter((key, index) => sent.indexOf(key) !== index);
    if (twice.length > 0) throw new Error(`Done twice: ${twice}\n${story.join('\n')}\n${digest(last)}`);
    for (const chat of names) {
      expect(sent.filter((key) => key.startsWith(`${chat}/`)).sort()).toEqual(['1', '2', '3', '4', '5', '6', '7'].map((key) => `${chat}/${key}`));
    }
  }
});
