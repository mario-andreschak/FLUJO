import { existsSync, readdirSync, promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect, createServer as createLine, type AddressInfo, type Server as Line, type Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EventSource } from 'eventsource';
import { createChatPageApi } from '@/frontend/chat/api';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { goneProcess } from './goneProcess';
import { nextTurn, waitUntil } from './waitFor';

/**
 * FLUJO with its real routes, runs and files behind a real connection, for tests of what a chat page asks of it. Only
 * the AI is played: a provider on this computer that answers at once, or thinks until the test lets it finish.
 */

type Tools = Array<{ name: string; args: Record<string, unknown> }>;
interface Asked { text: string; answer: (said: string | Tools) => void }

/** The AI behind the agents of the test. */
export class PlayedAi {
  /** While set, the AI thinks until the test lets it go on. */
  thinks = false;
  /** Set, the AI refuses the next question with this text. */
  refusesWith: string | undefined;
  /** The questions it has got, with everything it was told. It names chats without being told here. */
  readonly told: string[] = [];
  private open: Asked[] = [];

  /** Forgets who asked: a killed FLUJO never hears an answer. */
  forgetOpen(): void { this.open = []; }

  finishAll(): void {
    this.thinks = false;
    for (const { answer } of this.open.splice(0)) answer('Done.');
  }

  isThinkingAbout(text: string): boolean { return this.open.some(asked => asked.text.includes(text)); }

  async goOn(text: string, said: string | Tools = 'Done.'): Promise<void> {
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
    if (this.refusesWith !== undefined) {
      const message = this.refusesWith;
      this.refusesWith = undefined;
      response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message } }));
      return;
    }
    const answer = (said: string | Tools) => speak(response, body.stream === true, said, this.told.length);
    if (this.thinks) this.open.push({ text, answer });
    else answer('Done.');
  }
}

function speak(response: ServerResponse, streamed: boolean, said: string | Tools, turn: number): void {
  const calls = typeof said === 'string' ? undefined : said.map(({ name, args }, index) => ({
    id: `call_${turn}_${index}`, index, type: 'function', function: { name, arguments: JSON.stringify(args) },
  }));
  const message = { role: 'assistant', content: calls ? null : said, ...(calls ? { tool_calls: calls } : {}) };
  const answer = { id: 'answer', created: 1, model: 'played' };
  const reason = calls ? 'tool_calls' : 'stop';
  if (!streamed) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ...answer, object: 'chat.completion', choices: [{ index: 0, finish_reason: reason, message }] }));
    return;
  }
  const part = (delta: unknown, finish: string | null) =>
    `data: ${JSON.stringify({ ...answer, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(`${part(message, null)}${part({}, reason)}data: [DONE]\n\n`);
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
      socket.on('close', () => { this.sockets.delete(socket); end(); });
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

type Memory = Record<string, unknown>;

export class RealChatServer {
  readonly ai = new PlayedAi();
  /** Set, the data of this FLUJO is private, and its person unlocks it at every start. */
  passphrase: string | undefined;
  private readonly provider = createServer((request, response) => void this.ai.hear(request, response).catch(() => response.destroy()));
  private server!: Server;
  private port = 0;
  private readonly killed: Server[] = [];
  private stopTimers = () => {};
  private busy = 0;
  readonly way = new Way(() => this.port);
  private address = '';
  private folder = '';
  private readonly before = { fetch: globalThis.fetch, EventSource: globalThis.EventSource, folder: process.env.FLUJO_DATA_DIR };

  static async start(): Promise<RealChatServer> {
    const server = new RealChatServer();
    server.folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-real-chats-'));
    process.env.FLUJO_DATA_DIR = server.folder;
    await fs.mkdir(server.inDb(), { recursive: true });
    const provider = await listen(server.provider);
    server.address = await server.way.open();
    const { fetch } = globalThis;
    globalThis.fetch = ((input: RequestInfo | URL, options?: RequestInit) =>
      fetch(typeof input === 'string' ? new URL(input, server.address) : input, options)) as typeof fetch;
    globalThis.EventSource = class extends EventSource {
      constructor(url: string) { super(new URL(url, server.address)); }
    } as unknown as typeof globalThis.EventSource;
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

  inDb(...parts: string[]): string {
    return path.join(this.folder, 'workspaces', 'default-workspace', 'db', ...parts);
  }

  api() { return createChatPageApi(); }

  /** Something in the memory of the FLUJO that runs now. */
  part<Module>(name: string): Module { return require(`@/${name}`) as Module; }

  /** FLUJO is killed and started again: it knows what is on disk, and nothing else. */
  async restart(): Promise<void> {
    this.way.breakAll();
    this.stopTimers();
    await waitUntil(() => this.busy === 0, { waitingFor: 'the requests under way to end' });
    for (let turn = 0; turn < 20; turn += 1) await nextTurn();
    this.killed.push(this.server);
    this.ai.forgetOpen();
    await this.boot();
  }

  /** Nobody works any more, and everything is saved. */
  async rest(): Promise<void> {
    const { deliveries } = globalThis.__flujoChatDelivery!;
    const { getConversationPublicationDiagnostics } = this.part<typeof import('@/backend/execution/flow/conversationPublication')>(
      'backend/execution/flow/conversationPublication');
    const { getFlowRunAdmissionDiagnostics } = this.part<typeof import('@/backend/execution/flow/runAdmission')>('backend/execution/flow/runAdmission');
    const beingNamed = (globalThis as { __flujoChatsBeingNamed?: Map<string, unknown> }).__flujoChatsBeingNamed;
    await waitUntil(() => deliveries.size === 0 && !beingNamed?.size && getFlowRunAdmissionDiagnostics().activeRuns === 0
      && getConversationPublicationDiagnostics().owners === 0, { waitingFor: 'the agents to finish' });
  }

  async close(): Promise<void> {
    this.ai.finishAll();
    await this.rest();
    await this.part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>('backend/services/enduringAgents/behaviorMaintenance')
      .reconcileBehaviorMaintenanceRuns();
    await this.way.close();
    for (const server of [this.server, ...this.killed, this.provider]) await shut(server);
    Object.assign(globalThis, { fetch: this.before.fetch, EventSource: this.before.EventSource });
    this.forget();
    process.env.FLUJO_DATA_DIR = this.before.folder;
    await fs.rm(this.folder, { recursive: true, force: true, maxRetries: 10 });
  }

  /** Nobody renews the right to work of an agent with memory after its FLUJO was killed. */
  private keepTimers(): () => void {
    const timers = new Set<NodeJS.Timeout>();
    let isKilled = false;
    this.part<typeof import('@/backend/services/enduringAgents/runtimeClock')>('backend/services/enduringAgents/runtimeClock')
      ._setPersonaRuntimeClockForTests({
        now: () => Date.now(),
        monotonicNow: () => performance.now(),
        // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the real clock of FLUJO, which only forgets its timers
        sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
        setTimer: (done, ms) => {
          const timer = isKilled ? undefined : setTimeout(done, ms);
          if (timer) timers.add(timer);
          return { clear: () => clearTimeout(timer), unref: () => { timer?.unref(); } };
        },
      });
    return () => {
      isKilled = true;
      for (const timer of timers) clearTimeout(timer);
    };
  }

  private forget(): void {
    const memory = globalThis as unknown as Memory;
    for (const index of (memory.__flujoConversationIndexes as Map<string, { saveTimer?: NodeJS.Timeout }> | undefined)?.values() ?? []) {
      clearTimeout(index.saveTimer);
    }
    for (const name of Object.keys(memory)) if (/^__flujo(?!_workspace)/i.test(name)) delete memory[name];
    jest.resetModules();
  }

  private async boot(prepare: () => Promise<void> = async () => undefined): Promise<void> {
    this.forget();
    globalThis.__flujoRunOwner = goneProcess(this.killed.length);
    this.stopTimers = this.keepTimers();
    this.part<typeof import('@/backend/services/workspace/layoutReadiness')>('backend/services/workspace/layoutReadiness')
      .setWorkspaceLayoutPreparation(Promise.resolve());
    await prepare();
    this.server = createServer((incoming, outgoing) => {
      this.busy += 1;
      void answerRequest(incoming, outgoing).catch(error => {
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(500, { Connection: 'close' }).end(JSON.stringify({ error: String(error) }));
      }).finally(() => { this.busy -= 1; });
    });
    this.port = await listen(this.server);
    if (this.passphrase) {
      await this.part<typeof import('@/utils/encryption/secure')>('utils/encryption/secure').authenticate(this.passphrase);
    }
    const agents = this.part<typeof import('@/backend/services/enduringAgents')>('backend/services/enduringAgents');
    for (const { id } of await agents.listPersonas()) await agents.inspectAndReconcilePersonaRuntime(id);
    await agents.startPersonaFlowDispatcher();
    await this.part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>('backend/services/pendingInputs/goOnAfterRestart')
      .goOnAfterRestart({ full: true });
  }
}
