import { AsyncLocalStorage } from 'node:async_hooks';
import childProcess, { type ChildProcess } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { existsSync, readdirSync, promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import net, { connect, createServer as createLine, type AddressInfo, type Server as Line, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pauses from 'node:timers/promises';
import workerThreads, { type Worker } from 'node:worker_threads';
import { EventSource, type EventSourceInit } from 'eventsource';
import { createChatPageApi } from '@/frontend/chat/api';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { goneProcess } from './goneProcess';
import { nextTurn, waitUntil } from './waitFor';

/**
 * FLUJO with its real routes, runs and files behind a real connection, for tests of what a chat page asks of it. Only
 * the AI is played: a provider on this computer that answers at once, or thinks until the test lets it finish.
 */

type Tools = Array<{ name: string; args: Record<string, unknown> }>;
type PictureReply = { text: string; images: string[] };
type Said = string | Tools | PictureReply | { refusal: string; status?: number };
interface Asked { text: string; answer: (said: Said) => void; begin: (words: string) => void }

/** The AI behind the agents of the test. */
export class PlayedAi {
  /** While set, the AI thinks until the test lets it go on. */
  thinks = false;
  /** Set, the AI refuses the next question with this text. */
  refusesWith: string | undefined;
  /** Set, every answer says that it used this many tokens. */
  uses: { prompt_tokens: number; completion_tokens: number } | undefined;
  /** The questions it has got, with everything it was told. It names chats without being told here. */
  readonly told: string[] = [];
  private open: Asked[] = [];

  /** Forgets who asked: a killed FLUJO never hears an answer. */
  forgetOpen(): void { this.open = []; }

  finishAll(): void {
    this.thinks = false;
    for (const { answer } of this.open.splice(0)) answer('Done.');
  }

  isThinkingAbout(text: string): boolean { return this.thinkersAbout(text) > 0; }

  /** How many wait for an answer about this. Who was stopped waits no more. */
  thinkersAbout(text: string): number { return this.open.filter(asked => asked.text.includes(text)).length; }

  /** The AI writes these words and thinks on. */
  async begin(text: string, words: string): Promise<void> {
    await waitUntil(() => this.isThinkingAbout(text), { waitingFor: `the AI to be asked about ${text}` });
    this.open.find(one => one.text.includes(text))!.begin(words);
  }

  async goOn(text: string, said: Said = 'Done.'): Promise<void> {
    await waitUntil(() => this.isThinkingAbout(text), { waitingFor: `the AI to be asked about ${text}` });
    const asked = this.open.find(one => one.text.includes(text))!;
    this.open = this.open.filter(one => one !== asked);
    asked.answer(said);
  }

  async hear(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = JSON.parse(await textOf(request)) as { stream?: boolean; messages: unknown[] };
    const text = JSON.stringify(body.messages);
    if (text.includes(CHAT_NAME_INSTRUCTION)) {
      speak(response, body.stream === true, 'Named by its AI', 0);
      return;
    }
    this.told.push(text);
    const answer = (said: Said) => {
      if (typeof said === 'string' || Array.isArray(said) || 'images' in said) speak(response, body.stream === true, said, this.told.length, this.uses);
      else response.writeHead(said.status ?? 400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: said.refusal } }));
    };
    if (this.refusesWith !== undefined) {
      const refusal = this.refusesWith;
      this.refusesWith = undefined;
      answer({ refusal });
    } else if (this.thinks) {
      const asked: Asked = { text, answer, begin: words => write(response, { role: 'assistant', content: words }) };
      this.open.push(asked);
      response.on('close', () => { this.open = this.open.filter(one => one !== asked); });
    } else answer('Done.');
  }
}

const PLAYED = { id: 'answer', created: 1, model: 'played' };

function write(response: ServerResponse, delta: unknown, finish: string | null = null): void {
  if (!response.headersSent) response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.write(`data: ${JSON.stringify({ ...PLAYED, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
}

function speak(response: ServerResponse, streamed: boolean, said: string | Tools | PictureReply, turn: number, uses?: PlayedAi['uses']): void {
  const calls = Array.isArray(said) ? said.map(({ name, args }, index) => ({
    id: `call_${turn}_${index}`, index, type: 'function', function: { name, arguments: JSON.stringify(args) },
  })) : undefined;
  const images = !Array.isArray(said) && typeof said !== 'string'
    ? said.images.map(url => ({ image_url: { url } }))
    : undefined;
  const content = Array.isArray(said) ? null : typeof said === 'string' ? said : said.text;
  const message = {
    role: 'assistant',
    content,
    ...(calls ? { tool_calls: calls } : {}),
    ...(images ? { images } : {}),
  };
  const usage = uses && { ...uses, total_tokens: uses.prompt_tokens + uses.completion_tokens };
  const reason = calls ? 'tool_calls' : 'stop';
  if (!streamed) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ...PLAYED, object: 'chat.completion', choices: [{ index: 0, finish_reason: reason, message }], usage }));
    return;
  }
  write(response, message);
  write(response, {}, reason);
  if (usage) response.write(`data: ${JSON.stringify({ ...PLAYED, object: 'chat.completion.chunk', choices: [], usage })}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function textOf(stream: AsyncIterable<unknown>): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part as Buffer));
  return Buffer.concat(parts).toString('utf8');
}

const app = path.resolve(__dirname, '../../src/app');

/** The route Next would call for this address. */
function routeOf(pathname: string): { file: string; params: Record<string, string> } | undefined {
  let folder = app;
  const params: Record<string, string> = {};
  for (const part of pathname.split('/').filter(Boolean)) {
    if (existsSync(path.join(folder, part))) {
      folder = path.join(folder, part);
      continue;
    }
    const open = readdirSync(folder).find(name => /^\[\w+\]$/.test(name));
    if (!open) return undefined;
    params[open.slice(1, -1)] = decodeURIComponent(part);
    folder = path.join(folder, open);
  }
  return existsSync(path.join(folder, 'route.ts')) ? { file: path.join(folder, 'route.ts'), params } : undefined;
}

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

async function answerRequest(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
  const { NextRequest } = require('next/server') as typeof import('next/server');
  const url = new URL(incoming.url!, `http://${incoming.headers.host}`);
  const route = routeOf(url.pathname);
  const handler = route && (require(route.file) as Record<string, Handler | undefined>)[incoming.method!];
  if (!handler) {
    outgoing.writeHead(404).end();
    return;
  }
  const gone = new AbortController();
  outgoing.on('close', () => gone.abort());
  const hasBody = incoming.headers['transfer-encoding'] !== undefined || Number(incoming.headers['content-length'] ?? 0) > 0;
  const answer = await handler(new NextRequest(url, {
    method: incoming.method,
    headers: incoming.headers as Record<string, string>,
    signal: gone.signal,
    ...(hasBody ? { body: Readable.toWeb(incoming) as ReadableStream, duplex: 'half' as const } : {}),
  }), { params: Promise.resolve(route.params) });
  const pageHasLeft = outgoing.destroyed || outgoing.closed;
  if (pageHasLeft) {
    await answer.body?.cancel();
    return;
  }
  outgoing.writeHead(answer.status, { ...Object.fromEntries(answer.headers), Connection: 'close' });
  outgoing.flushHeaders();
  if (answer.body) await pipeline(Readable.fromWeb(answer.body as never), outgoing);
  else outgoing.end();
}

/** Where the connection of a request breaks: this share of the request, or of its answer, still travels. */
export interface Cut { way: 'there' | 'back'; share: number }

function lengthOf(message: Buffer): number | undefined {
  const head = message.indexOf('\r\n\r\n');
  if (head < 0) return undefined;
  const length = /\r\ncontent-length: *(\d+)/i.exec(message.subarray(0, head).toString('latin1'));
  return length ? head + 4 + Number(length[1]) : undefined;
}

/** The network between the pages and FLUJO. */
class Way {
  readonly cuts: Cut[] = [];
  private sockets = new Set<Socket>();
  private line: Line;

  constructor(private readonly target: () => number) {
    this.line = createLine(page => this.join(page));
  }

  async open(): Promise<string> {
    await new Promise<void>(resolve => this.line.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.line.address() as AddressInfo).port}`;
  }

  breakAll(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  async close(): Promise<void> {
    this.breakAll();
    await new Promise<void>(resolve => this.line.close(() => resolve()));
  }

  private join(page: Socket): void {
    const server = connect(this.target(), '127.0.0.1');
    const cut = this.cuts.shift();
    const end = () => { page.destroy(); server.destroy(); };
    const carry = (from: Socket, to: Socket, share: number | undefined) => {
      let carried = Buffer.alloc(0);
      let sent = 0;
      from.on('data', (part: Buffer) => {
        if (share === undefined) {
          to.write(part);
          return;
        }
        carried = Buffer.concat([carried, part]);
        const length = lengthOf(carried);
        if (length === undefined || carried.length < length) return;
        const last = Math.floor(length * share);
        to.write(carried.subarray(sent, last), end);
        sent = last;
      });
      from.on('end', () => to.end());
    };
    carry(page, server, cut?.way === 'there' ? cut.share : undefined);
    carry(server, page, cut?.way === 'back' ? cut.share : undefined);
    for (const socket of [page, server]) {
      this.sockets.add(socket);
      socket.on('error', end);
      socket.on('close', () => {
        this.sockets.delete(socket);
        // Once FLUJO has sent its whole answer it hangs up, and the page still gets the rest.
        if (socket === page || !page.writableEnded) end();
      });
    }
  }
}

type Act = (...what: unknown[]) => unknown;
const FILE_ACTS = ['appendFile', 'chmod', 'close', 'datasync', 'read', 'readFile', 'readv', 'stat', 'sync', 'truncate', 'utimes', 'write', 'writeFile', 'writev'];

/**
 * A new FLUJO removes the locks of an ended process by itself, also one that was just being given back. Here both are the
 * same process, so it would wait for them.
 */
export async function removeLocks(dataFolder: string): Promise<void> {
  const workspaces = path.join(dataFolder, 'workspaces');
  for (const workspace of await fs.readdir(workspaces)) {
    const db = path.join(workspaces, workspace, 'db');
    const names = await fs.readdir(db, { recursive: true }).catch(() => []);
    await Promise.all(names.filter(name => /\.lock(\.|$)/.test(name)).map(name => fs.rm(path.join(db, name), { force: true })));
  }
}

/**
 * The process of one FLUJO, although all of them run in this one: once it ended, its work hears nothing any more from the
 * disk, the network, a timer or a program. Work that went on would load its parts into the FLUJO that runs after it.
 */
class Life {
  private static readonly ofWork = new AsyncLocalStorage<Life>();
  /** The `setTimeout` that knows whose timer it starts. */
  private static ownTimeout: unknown;
  private readonly began = performance.now();
  private isOver = false;
  private diskWork = 0;
  private readonly files = new Set<fs.FileHandle>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly programs = new Set<ChildProcess>();
  private readonly threads = new Set<Worker>();
  private readonly lines = new Set<Socket>();
  private readonly contexts = new Set<AsyncLocalStorage<unknown>>();

  static ofThisWork(): Life | undefined { return Life.ofWork.getStore(); }

  /** Everything this work starts, now or later, belongs to this FLUJO. */
  serve<Result>(work: () => Result): Result { return Life.ofWork.run(this, work); }

  /** What the disk was told is still done, then the files are closed, as a computer does it when a process ends. */
  async end(): Promise<void> {
    if (globalThis.setTimeout !== Life.ownTimeout) {
      throw new Error('Something replaced `setTimeout` after FLUJO had started, so the timers of a FLUJO that ended would go on and spoil '
        + 'the next one. A test takes the parts of Node with `takeNodeParts` (helpers/nodeParts.ts), and only that.');
    }
    this.isOver = true;
    for (const timer of this.timers) clearTimeout(timer);
    for (const program of this.programs) {
      for (const part of [program, ...program.stdio]) part?.removeAllListeners();
      program.kill('SIGKILL');
    }
    for (const line of this.lines) line.on('error', () => undefined).destroy();
    await waitUntil(() => this.diskWork === 0, { waitingFor: 'the disk to finish what it was told' });
    await Promise.all([...this.files].map(file => file.close()));
    for (let turn = 0; turn < 20; turn += 1) await nextTurn();
  }

  /**
   * Node 22 copies each of them with every promise, for as long as it is switched on. Work that heard that its line is gone
   * still looks into them on its way to the disk, where it stops.
   */
  letGoOfContexts(): void {
    for (const context of this.contexts) context.disable();
  }

  /** A process takes its threads with it. Windows deletes no folder in which one of them has a file open. */
  async endThreads(): Promise<void> {
    await Promise.all([...this.threads].map(thread => thread.removeAllListeners().on('error', () => undefined).terminate()));
  }

  /** An answer from outside, for as long as somebody is there to hear it. */
  hear<Answer>(ask: () => Promise<Answer>): Promise<Answer> {
    return new Promise((resolve, reject) => {
      if (this.isOver) return;
      ask().then(answer => { if (!this.isOver) resolve(answer); }, error => { if (!this.isOver) reject(error); });
    });
  }

  static watchDisk(): () => void {
    const real = { ...fs };
    const disk = fs as unknown as Record<string, Act>;
    for (const [name, act] of Object.entries(real)) {
      if (typeof act !== 'function' || name === 'watch') continue;
      disk[name] = (...what) => {
        const go = () => (act as Act)(...what) as Promise<unknown>;
        return Life.ofThisWork()?.useDisk(go) ?? go();
      };
    }
    return () => { Object.assign(fs, real); };
  }

  /** How long FLUJO runs tells it which files are left from before it started. */
  static watchUptime(): () => void {
    const { uptime } = process;
    process.uptime = () => {
      const life = Life.ofThisWork();
      return life ? (performance.now() - life.began) / 1000 : uptime();
    };
    return () => { process.uptime = uptime; };
  }

  static watchContexts(): () => void {
    const { run } = AsyncLocalStorage.prototype;
    AsyncLocalStorage.prototype.run = function (this: AsyncLocalStorage<unknown>, ...what: Parameters<typeof run>) {
      const life = this === Life.ofWork ? undefined : Life.ofThisWork();
      if (life && this !== (globalThis as unknown as Memory).__flujo_workspace_als) life.contexts.add(this);
      return run.apply(this, what);
    } as typeof run;
    return () => { AsyncLocalStorage.prototype.run = run; };
  }

  static watchTimers(): () => void {
    const real = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };
    const pause = { setTimeout: pauses.setTimeout, setImmediate: pauses.setImmediate };
    const watched = (start: typeof setTimeout, isOnce: boolean) => Object.defineProperties((work: Act, ms?: number, ...what: unknown[]) => {
      const life = Life.ofThisWork();
      if (!life) return start(work, ms, ...what);
      const timer = start(() => {
        if (isOnce) life.timers.delete(timer);
        if (!life.isOver) work(...what);
      }, ms);
      if (life.isOver) clearTimeout(timer);
      else life.timers.add(timer);
      return timer;
    }, Object.getOwnPropertyDescriptors(start));
    const { ownTimeout } = Life;
    Object.assign(globalThis, { setTimeout: watched(real.setTimeout, true), setInterval: watched(real.setInterval as typeof setTimeout, false) });
    Life.ownTimeout = globalThis.setTimeout;
    pauses.setTimeout = (...what) => Life.ofThisWork()?.hear(() => pause.setTimeout(...what)) ?? pause.setTimeout(...what);
    pauses.setImmediate = (...what) => Life.ofThisWork()?.hear(() => pause.setImmediate(...what)) ?? pause.setImmediate(...what);
    return () => { Object.assign(globalThis, real); Object.assign(pauses, pause); Life.ownTimeout = ownTimeout; };
  }

  static watchProgramsAndLines(): () => void {
    const { spawn } = childProcess;
    const call = net.connect;
    childProcess.spawn = ((...what: Parameters<typeof spawn>) => {
      const program = spawn(...what);
      const life = Life.ofThisWork();
      if (life?.isOver) program.kill('SIGKILL');
      life?.programs.add(program);
      program.once('exit', () => life?.programs.delete(program));
      return program;
    }) as typeof spawn;
    net.connect = ((...what: Parameters<typeof call>) => {
      const line = call(...what);
      const life = Life.ofThisWork();
      life?.lines.add(line);
      line.once('close', () => life?.lines.delete(line));
      return line;
    }) as typeof call;
    return () => { childProcess.spawn = spawn; net.connect = call; };
  }

  /** A thread that the test itself had started belongs to the FLUJO that runs at that moment. */
  static watchThreads(running: () => Life): () => void {
    const { Worker: RealWorker } = workerThreads;
    Object.assign(workerThreads, {
      Worker: class extends RealWorker {
        constructor(...what: ConstructorParameters<typeof RealWorker>) {
          super(...what);
          const life = Life.ofThisWork() ?? running();
          life.threads.add(this);
          this.once('exit', () => life.threads.delete(this));
          if (life.isOver) void this.terminate();
        }
      },
    });
    return () => { Object.assign(workerThreads, { Worker: RealWorker }); };
  }

  private useDisk(act: () => Promise<unknown>): Promise<unknown> {
    return this.hear(async () => {
      this.diskWork += 1;
      try {
        const answer = await act();
        if (typeof (answer as fs.FileHandle | undefined)?.datasync === 'function') this.hold(answer as fs.FileHandle);
        return answer;
      } finally {
        this.diskWork -= 1;
      }
    });
  }

  private hold(file: fs.FileHandle): void {
    this.files.add(file);
    (file as unknown as EventEmitter).once('close', () => this.files.delete(file));
    const acts = file as unknown as Record<string, Act>;
    for (const name of FILE_ACTS) {
      const act = acts[name].bind(file);
      const go = (what: unknown[]) => act(...what) as Promise<unknown>;
      acts[name] = (...what) => (Life.ofThisWork() === this ? this.useDisk(() => go(what)) : go(what));
    }
  }
}

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
};

const shut = async (server: Server): Promise<void> => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
};

const node = (id: string, type: string, properties: Record<string, unknown> = {}) =>
  ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });

/** An agent that can ask the person. */
const agent = {
  id: 'agent',
  name: 'Agent',
  nodes: [node('start', 'start'), node('work', 'process', { boundModel: 'played', promptTemplate: 'You help.', allowQuestion: true })],
  edges: [{ id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } }],
} as unknown as Flow;

export const realSetup: ChatSetup = { answerer: { kind: 'agent', id: 'agent', name: 'Agent' }, apps: [], level: 'never' };

type Memory = Record<string | symbol, unknown>;

/** What FLUJO keeps for all of its parts, by a name or by a symbol. */
const OWN_ENVIRONMENT = ['FLUJO_BASE_URL', 'FLUJO_DATA_DIR', 'FLUJO_WRITER_LEASE_IDLE_MS', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'MODAL_CONFIG_PATH'];

function setEnvironment(values: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

const MEMORY_OF_FLUJO = /^(__flujo(?!_workspace_als$)|__mcp|flujo[.:])/i;

/** A killed FLUJO starts again after a minute: until then an agent with memory keeps its place for the work that ended. */
const OFF_MS = 60_000;

export class RealChatServer {
  readonly ai = new PlayedAi();
  /** Set, the data of this FLUJO is private, and its person unlocks it at every start. */
  passphrase: string | undefined;
  private readonly provider = createServer((request, response) => void this.ai.hear(request, response).catch(() => response.destroy()));
  private server!: Server;
  private port = 0;
  private readonly killed: Server[] = [];
  private life = new Life();
  private readonly stopWatching = [
    Life.watchDisk(), Life.watchTimers(), Life.watchProgramsAndLines(), Life.watchThreads(() => this.life), Life.watchContexts(), Life.watchUptime(),
  ];
  readonly way = new Way(() => this.port);
  address = '';
  private folder = '';
  private readonly before = { fetch: globalThis.fetch, EventSource: globalThis.EventSource, BroadcastChannel: globalThis.BroadcastChannel };
  private readonly environmentBefore = Object.fromEntries(OWN_ENVIRONMENT.map(name => [name, process.env[name]]));

  static async start(): Promise<RealChatServer> {
    const server = new RealChatServer();
    server.folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-real-chats-'));
    setEnvironment({
      FLUJO_DATA_DIR: server.folder, FLUJO_WRITER_LEASE_IDLE_MS: undefined,
      CLAUDE_CONFIG_DIR: path.join(server.personFolder, '.claude'), CODEX_HOME: path.join(server.personFolder, '.codex'),
      MODAL_CONFIG_PATH: path.join(server.personFolder, '.modal.toml'),
    });
    await fs.mkdir(server.inDb(), { recursive: true });
    const provider = await listen(server.provider);
    server.address = await server.way.open();
    setEnvironment({ FLUJO_BASE_URL: server.address });
    const { fetch } = globalThis;
    globalThis.fetch = ((input: RequestInfo | URL, options?: RequestInit) => {
      const ask = () => fetch(input instanceof Request ? input : server.urlOf(input), options);
      return Life.ofThisWork()?.hear(ask) ?? ask();
    }) as typeof fetch;
    globalThis.EventSource = class extends EventSource {
      constructor(url: string, options?: EventSourceInit) { super(server.urlOf(url), options); }
    } as unknown as typeof globalThis.EventSource;
    Reflect.deleteProperty(globalThis, 'BroadcastChannel');
    await server.boot(async () => {
      const { saveItem } = require('@/utils/storage/backend') as typeof import('@/utils/storage/backend');
      const { flowService } = require('@/backend/services/flow') as typeof import('@/backend/services/flow');
      const { migrateShippedMcpServers } = require('@/backend/services/mcp/shippedServerMigration') as typeof import('@/backend/services/mcp/shippedServerMigration');
      await saveItem('models' as StorageKey, [{
        id: 'played', name: 'played', provider: 'openai', adapter: 'openai', ApiKey: 'played', baseUrl: `http://127.0.0.1:${provider}/v1`,
      }]);
      await flowService.saveFlow(agent);
      await migrateShippedMcpServers();
    });
    return server;
  }

  /** A page asks at its own address, and this FLUJO answers there. */
  private urlOf(asked: string | URL): URL {
    const url = new URL(asked, this.address);
    return url.origin === globalThis.location?.origin ? new URL(`${url.pathname}${url.search}`, this.address) : url;
  }

  inDb(...parts: string[]): string {
    return path.join(this.folder, 'workspaces', 'default-workspace', 'db', ...parts);
  }

  api() { return createChatPageApi(); }

  /** Something in the memory of the FLUJO that runs now. */
  part<Module>(name: string): Module { return require(`@/${name}`) as Module; }

  /** This FLUJO does something with its apps. What it starts for that ends with it. */
  withApps<Result>(work: (apps: typeof import('@/backend/services/mcp').mcpService) => Result): Result {
    return this.life.serve(() => work(this.part<typeof import('@/backend/services/mcp')>('backend/services/mcp').mcpService));
  }

  /** FLUJO is killed and started again: it knows what is on disk, and nothing else. */
  async restart(meanwhile: () => Promise<void> = async () => undefined): Promise<void> {
    const { life } = this;
    this.killed.push(this.server);
    this.server.close();
    const ended = this.end();
    this.way.breakAll();
    this.ai.forgetOpen();
    await ended;
    await removeLocks(this.folder);
    await meanwhile();
    await this.boot();
    life.letGoOfContexts();
  }

  /** Nobody works any more, nobody is about to go on with the answer of a person, and everything is saved. */
  async rest(): Promise<void> {
    const { deliveries } = globalThis.__flujoChatDelivery!;
    const { getConversationPublicationDiagnostics } = this.part<typeof import('@/backend/execution/flow/conversationPublication')>(
      'backend/execution/flow/conversationPublication');
    const { getFlowRunAdmissionDiagnostics } = this.part<typeof import('@/backend/execution/flow/runAdmission')>('backend/execution/flow/runAdmission');
    const { listRememberedHumanTaskEntries } = this.part<typeof import('@/backend/services/humanTasks/humanTaskIndex')>(
      'backend/services/humanTasks/humanTaskIndex');
    const beingNamed = (globalThis as { __flujoChatsBeingNamed?: Map<string, unknown> }).__flujoChatsBeingNamed;
    await waitUntil(async () => !(await listRememberedHumanTaskEntries()).some(({ status }) => status === 'decided')
      && deliveries.size === 0 && !beingNamed?.size && getFlowRunAdmissionDiagnostics().activeRuns === 0
      && getConversationPublicationDiagnostics().owners === 0, { waitingFor: 'the agents to finish' });
  }

  async close(): Promise<void> {
    this.ai.finishAll();
    await this.rest();
    await this.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
    await this.part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>('backend/services/enduringAgents/behaviorMaintenance')
      .reconcileBehaviorMaintenanceRuns();
    await this.way.close();
    await this.end();
    for (const server of [this.server, ...this.killed, this.provider]) await shut(server);
    Object.assign(globalThis, { fetch: this.before.fetch, EventSource: this.before.EventSource, BroadcastChannel: this.before.BroadcastChannel });
    this.forget();
    setEnvironment(this.environmentBefore);
    for (const stop of this.stopWatching) stop();
    this.life.letGoOfContexts();
    for (const folder of [this.folder, this.personFolder]) await removeWithRetry(folder);
  }

  /** Stands for the home folder, so that a walk never reads the talks and sign-ins of whoever runs the tests. */
  private get personFolder(): string {
    return `${this.folder}-person`;
  }

  private async end(): Promise<void> {
    interface Thread { close(): Promise<void> }
    const { __flujoEarlierFiles: files, __flujoConversationSearches: searches, __flujoUltrateams: teams } = globalThis as {
      __flujoEarlierFiles?: Map<string, Thread>; __flujoConversationSearches?: Map<string, Thread>; __flujoUltrateams?: Map<string, { team: Thread }>;
    };
    await this.life.end();
    const boards = [...teams?.values() ?? []].map(({ team }) => team);
    await Promise.all([...files?.values() ?? [], ...searches?.values() ?? [], ...boards].map(thread => thread.close()));
    await this.life.endThreads();
  }

  private forget(): void {
    const memory = globalThis as unknown as Memory;
    for (const index of (memory.__flujoUnsavedIndexes as Set<{ saveTimer?: NodeJS.Timeout }> | undefined) ?? []) {
      clearTimeout(index.saveTimer);
    }
    for (const name of Reflect.ownKeys(memory)) {
      if (!MEMORY_OF_FLUJO.test(typeof name === 'symbol' ? name.description ?? '' : name)) continue;
      delete memory[name];
    }
    jest.resetModules();
  }

  private boot(prepare: () => Promise<void> = async () => undefined): Promise<void> {
    this.forget();
    globalThis.__flujoRunOwner = goneProcess(this.killed.length);
    this.life = new Life();
    return this.life.serve(() => this.begin(this.life, prepare));
  }

  private async begin(life: Life, prepare: () => Promise<void>): Promise<void> {
    const { getPersonaFilesystemClock, _setPersonaRuntimeClockForTests } = this.part<typeof import('@/backend/services/enduringAgents/runtimeClock')>(
      'backend/services/enduringAgents/runtimeClock');
    const clock = getPersonaFilesystemClock();
    _setPersonaRuntimeClockForTests({ ...clock, now: () => clock.now() + this.killed.length * OFF_MS });
    this.part<typeof import('@/backend/services/workspace/layoutReadiness')>('backend/services/workspace/layoutReadiness')
      .setWorkspaceLayoutPreparation(Promise.resolve());
    await prepare();
    this.server = createServer((incoming, outgoing) => {
      void life.serve(() => answerRequest(incoming, outgoing)).catch(error => {
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(500, { Connection: 'close' }).end(JSON.stringify({ error: String(error) }));
      });
    });
    this.port = await listen(this.server);
    if (this.passphrase) {
      await this.part<typeof import('@/utils/encryption/secure')>('utils/encryption/secure').authenticate(this.passphrase);
    }
    await this.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .resumeInterruptedInstallations();
    await this.part<typeof import('@/backend/services/mcp/serverRename')>('backend/services/mcp/serverRename')
      .followServerRenames();
    const agents = this.part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents');
    for (const { id } of await agents.listPersonas()) await agents.inspectAndReconcilePersonaRuntime(id);
    await agents.startPersonaFlowDispatcher();
    await this.part<typeof import('@/backend/execution/meeting')>('backend/execution/meeting').meetingEngine.healMeetings();
    await this.goOnWithLeftWork({ full: true });
  }

  /** What FLUJO does after its start, and then once a minute. */
  goOnWithLeftWork(options = { full: false }): Promise<void> {
    return this.part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>('backend/services/pendingInputs/goOnAfterRestart')
      .goOnAfterRestart(options);
  }
}
