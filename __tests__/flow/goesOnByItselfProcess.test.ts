/**
 * FLUJO is killed at random moments of chats that read, send and let a step without an AI and a helper send, half of the time right after a tool
 * did something, and starts again: nothing is sent twice, no result and no answer is lost, and every chat comes to its end (docs/architecture/goes-on-by-itself.md).
 * One chat asks its person before it sends. The others never ask, so their AI looks what a call that was cut off has done.
 * GOES_ON_KILLS says how often, for a longer run.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { waitUntil } from '../helpers/waitFor';

const KILLS = Number(process.env.GOES_ON_KILLS ?? 8);
const CHATS = 3;
/**
 * After this many kills the chats of a round may come to their end, so that every kill meets chats that still work.
 * The third one at the same step lets a chat rest (__tests__/chat/restsWhenItEndsFlujo.test.ts).
 */
const KILLS_IN_A_ROUND = 2;
/** A computer that has much to do takes long. FLUJO is stuck when nothing at all happens for this long. */
const STUCK_AFTER_MS = 60_000;
jest.setTimeout(600_000);

type Call = { name: string; key?: string; task?: string };
interface Wire { role: string; content?: unknown; tool_call_id?: string; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }
interface SeenChat {
  status: string; listed: string; root: string; error?: string;
  matters: Array<{ id: string; kind: string; actions: string[]; options: { arguments?: string } }>;
  messages: Array<{ id: string; role: string; content: unknown; calls?: Array<[string, string, string]>; call?: string; flujoNotice?: string; outOfContext?: true }>;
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

/** An agent with memory asks once more after its work, whether there is something to remember. */
const isAskedToRemember = ({ tools = [] }: Asked) => !tools.some((tool) => tool.function.name.includes('read_it'));

const sentKeys = async () => (await fs.readFile(effects, 'utf8')).split('\n').filter((line) => line.startsWith('send_it ')).map((line) => line.slice(8));

/**
 * The AI looks at its talk: what has a result is done, the person's word counts, and everything else is asked for again. Where it is told to look,
 * it looks what was sent, also for the step without an AI before it.
 */
async function nextOf(messages: Wire[]): Promise<Call[] | string> {
  const told = JSON.stringify(messages);
  const helper = told.includes('You are the helper.');
  const chat = /(?:Work on|Help) (chat-\d+)\./.exec(told)![1];
  const keys = new Map(messages.flatMap(({ tool_calls: calls = [] }) => calls.map(({ id, function: { arguments: args } }) => {
    const { key, task } = JSON.parse(args) as Call;
    return [id, key ?? (task && `${chat}/helped`)] as const;
  })));
  const results = messages.flatMap(({ role, content, tool_call_id: call }) => role === 'tool' ? [{ key: keys.get(call!), text: String(JSON.stringify(content)) }] : []);
  const isUnknown = ({ text }: { text: string }) => text.includes('nobody knows whether it finished');
  const there = results.some(isUnknown) ? await sentKeys() : [];
  const isDone = ({ key }: Call) => results.some((result) => result.key === key
    && (new RegExp(`(sent|read|helped) ${key}`).test(result.text) || result.text.includes('The person says that it happened') || (isUnknown(result) && there.includes(key!))));
  const leftBefore = [...new Set(results.flatMap((result) => isUnknown(result) ? [result.key!] : []))].map(sends).filter((call) => !isDone(call));
  const round = leftBefore.length > 0 ? leftBefore : plans[helper ? 'helper' : 'worker'](chat).find((calls) => !calls.every(isDone));
  return round ? round.filter((call) => !isDone(call)) : helper ? `helped ${chat}/helped` : `Everything of ${chat} is done.`;
}

let turn = 0;
interface Asked { stream?: boolean; messages: Wire[]; tools?: Array<{ function: { name: string } }> }
async function answerAsAi(response: ServerResponse, body: Asked): Promise<void> {
  const next = isAskedToRemember(body) ? 'Nothing to remember.' : await nextOf(body.messages);
  const offered = (name: string) => body.tools!.find((tool) => tool.function.name.includes(name))!.function.name;
  turn += 1;
  const calls = typeof next === 'string' ? undefined : next.map(({ name, key, task }, index) => ({
    id: `call_${turn}_${index}`, index, type: 'function', function: { name: offered(name), arguments: JSON.stringify(task ? { task } : { key }) },
  }));
  const message = { role: 'assistant', content: calls ? null : next, ...(calls ? { tool_calls: calls } : {}) };
  const answer = { id: 'answer', created: 1, model: 'played' };
  const reason = calls ? 'tool_calls' : 'stop';
  // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the played AI takes its time, so that a kill can meet a call to it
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
  // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the same between two parts of its answer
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
  const compiled = process.env.FLUJO_TEST_COMPILED_SOURCES;
  const child = spawn(process.execPath, [...process.execArgv, path.resolve(__dirname, 'fixtures/goesOnProcess.cjs'), aiAddress, ...chats], {
    cwd: process.cwd(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, NODE_PATH: process.env.NODE_PATH,
      HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, NODE_ENV: 'test',
      FLUJO_TEST_COMPILED_SOURCES: compiled, NODE_COMPILE_CACHE: compiled && path.join(compiled, 'node'), FLUJO_DATA_DIR: folder, EFFECTS: effects, TOOL_MS: '60', FLUJO_CHAT_ADMISSION_WAIT_MS: '3000',
    },
  });
  running.add(child);
  let output = '';
  child.stdout!.on('data', (part) => { output += String(part); });
  child.stderr!.on('data', (part) => { output += String(part); });
  const flujo = { child, started: false, seen: {} as Record<string, SeenChat>, failed: undefined as string | undefined, refused: new Set<string>(), outcomes: [] as string[], output: () => output };
  child.on('message', (report: Report) => {
    if (report.failed) flujo.failed = report.failed;
    if (report.started) flujo.started = true;
    if (report.answered) flujo.outcomes.push(`${report.outcome} ${report.answered}`);
    if (report.outcome === 'refused') flujo.refused.add(report.answered!);
    if (report.seen) flujo.seen = report.seen;
  });
  return flujo;
}

type Flujo = ReturnType<typeof startFlujo>;

const talkOf = (seen: Record<string, SeenChat>) => Object.entries(seen).map(([chat, { status, listed, error, matters, messages }]) => [
  `${chat} ${status}/${listed} ${error ?? ''} asks ${JSON.stringify(matters)}`,
  ...messages.map(({ id, role, content, calls, call, flujoNotice, outOfContext }) => `  ${id.slice(0, 8)} ${role} ${outOfContext ? 'only shown' : ''} ${flujoNotice ?? ''} ${call ?? ''} ${JSON.stringify(calls ?? content)?.slice(0, 160)}`),
].join('\n')).join('\n');

/** Chats that somebody sees through, from their first message to the last answer. */
class Round {
  private readonly story: string[] = [];
  private readonly known = new Map<string, Map<string, SeenChat['messages'][number]>>();
  private readonly answered = new Set<string>();

  constructor(private readonly chats: string[]) {}

  private fail(why: string, ...flujos: Flujo[]): never {
    throw new Error([why, ...this.story, ...flujos.flatMap(({ child, seen, refused, outcomes, output }) => [
      `FLUJO ${child.pid} refused ${[...refused]}, answered ${outcomes.join(', ')}`, talkOf(seen), output().slice(-6_000),
    ])].join('\n'));
  }

  /** The person looks where it should have happened and says what they see. Where that FLUJO says that another one works on it, they answer there. */
  private async answer(flujos: Flujo[]): Promise<void> {
    const [flujo] = flujos;
    const done = await sentKeys();
    for (const { id, kind, actions, options } of Object.values(flujo.seen).flatMap(({ matters }) => matters)) {
      const asksFirst = kind === 'approval' && actions.includes('approve');
      if (!asksFirst && (kind !== 'decision' || actions.join() !== 'happened,again,stop')) this.fail(`It asks for something else: ${id} ${kind} ${actions}`, flujo);
      if (!id.startsWith(this.chats[0]) && this.chats.some((chat) => id.startsWith(chat))) this.fail(`A chat that never asks asks: ${id}`, flujo);
      const { key } = JSON.parse(options.arguments!) as Call;
      if (flujos.every(({ refused }) => refused.has(id))) for (const { refused } of flujos) {
        refused.delete(id);
        this.answered.clear();
      }
      const { child } = flujos.find(({ refused }) => !refused.has(id))!;
      const asked = `${child.pid} ${id} ${kind}`;
      if (this.answered.has(asked)) continue;
      this.answered.add(asked);
      const action = asksFirst ? 'approve' : done.includes(key!) ? 'happened' : 'again';
      this.story.push(`${action} ${key}`);
      child.send({ id, action });
    }
  }

  /** The upkeep of a memory is no chat of the person: it may end, and is begun again later. */
  private look(flujo: Flujo): void {
    for (const [chat, { messages, status, root }] of Object.entries(flujo.seen)) {
      if (!this.chats.includes(root)) continue;
      if (status === 'error') this.fail(`${chat} ended with an error`, flujo);
      const now = new Map(messages.map((message) => [message.id, message]));
      const lost = [...this.known.get(chat)?.values() ?? []].filter(({ id }) => !now.has(id));
      if (lost.length > 0) this.fail(`${chat} lost ${JSON.stringify(lost)}`, flujo);
      this.known.set(chat, now);
    }
  }

  isDone({ seen }: Flujo): boolean {
    return this.chats.every((chat) => seen[chat]?.status === 'completed' && seen[chat].listed === 'completed');
  }

  /** One life of FLUJO, or of several with the same folder. True when the work came to its end in it. */
  async live(isKilled: boolean, atOnce: number): Promise<boolean> {
    const done = async () => (await fs.stat(effects)).size;
    const before = await done();
    const flujos = Array.from({ length: atOnce }, (_, index) => startFlujo(index === 0 ? this.chats : []));
    await waitUntil(() => flujos.every(({ started, failed, child }) => started || failed || child.exitCode !== null), { waitingFor: 'FLUJO to start' })
      .catch(() => this.fail('FLUJO does not start', flujos.find(({ started }) => !started)!));
    let stands = '';
    let movedAt = Date.now();
    const isAfterATool = isKilled && Math.random() < 0.5;
    let end = isKilled && !isAfterATool ? Date.now() + Math.random() * 1_200 : Infinity;
    await waitUntil(async () => {
      for (const flujo of flujos) if (flujo.failed || flujo.child.exitCode !== null) this.fail(`FLUJO ended by itself: ${flujo.failed}`, flujo);
      if (isAfterATool && end === Infinity && await done() > before) end = Date.now() + Math.random() * 120;
      if (Date.now() >= end || flujos.every((flujo) => this.isDone(flujo))) return true;
      const now = JSON.stringify([await done(), this.answered.size, ...flujos.map(({ seen, outcomes }) => [outcomes.length, Object.values(seen).map(({ status, messages }) => [status, messages.length])])]);
      if (now !== stands) [stands, movedAt] = [now, Date.now()];
      if (Date.now() - movedAt > STUCK_AFTER_MS) this.fail('Nothing goes on any more', ...flujos);
      if (atOnce === 1) this.look(flujos[0]);
      await this.answer(flujos);
      return false;
    }, { waitingFor: 'the end of this FLUJO' });
    const last = flujos.every((flujo) => this.isDone(flujo)) ? flujos[0] : undefined;
    await Promise.all(flujos.map(({ child }) => kill(child)));
    this.story.push(`killed after ${(await sentKeys()).at(-1)}`);
    if (last) await this.check(last);
    return last !== undefined;
  }

  private async check(flujo: Flujo): Promise<void> {
    const sent = await sentKeys();
    for (const chat of this.chats) {
      const { messages } = flujo.seen[chat];
      const keys = sent.filter((key) => key.startsWith(`${chat}/`)).map((key) => key.split('/')[1]).sort();
      if (keys.join() !== '1,2,3,4,5,6,7,8,9') this.fail(`${chat} sent ${keys}`, flujo);
      expect(messages.filter(({ role, flujoNotice }) => role === 'user' && !flujoNotice)).toHaveLength(1);
      expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: `Everything of ${chat} is done.` });
      expect(messages.flatMap(({ content }) => /note\.$/.test(String(content)) ? [content] : [])).toEqual(['First note.', 'Second note.']);
      const calls = messages.flatMap(({ calls: each = [] }) => each.map(([id]) => id));
      const results = messages.flatMap(({ call }) => call ? [call] : []);
      if (results.sort().join() !== calls.sort().join()) this.fail(`${chat} has calls ${calls} with results ${results}`, flujo);
    }
  }

  get tellsOfRestart(): boolean {
    return [...this.known.values()].some((messages) => [...messages.values()].some(({ flujoNotice }) => flujoNotice === 'restarted'));
  }
}

const newChats = (round: number) => Array.from({ length: CHATS }, (_, index) => `chat-${index + 1}${round}`);

const rounds = Array.from({ length: Math.ceil(KILLS / KILLS_IN_A_ROUND) }, (_, index) => index + 1);

/** `atOnce`: how many FLUJO work with the same folder. */
async function killAgainAndAgain(number: number, atOnce: number): Promise<Round> {
  const round = new Round(newChats(number));
  for (let left = KILLS_IN_A_ROUND; !await round.live(left > 0, atOnce);) left -= 1;
  return round;
}

describe('one FLUJO', () => {
  let someTellOfRestart = false;

  it.each(rounds)('does nothing twice and loses nothing, however often it is killed (round %i)', async (number) => {
    someTellOfRestart = (await killAgainAndAgain(number, 1)).tellsOfRestart || someTellOfRestart;
  });

  it('tells in its chats that it was started again', () => expect(someTellOfRestart).toBe(true));
});

it.each(rounds)('goes on only once when two FLUJO start with the same folder (round %i)', async (number) => {
  await killAgainAndAgain(number, 2);
});
