import { randomUUID } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerA2APeer } from '@/backend/services/a2a/peers';
import type { A2AMessage, A2ATaskState } from '@/shared/types/a2a';

/** What an outside agent was asked. */
export interface AskedTurn {
  text: string;
  contextId?: string;
  taskId?: string;
  skillId?: string;
}

/** What it does then: it answers, asks back, fails, or works until a test says so. */
export type AgentTurn = { answer: string; state?: A2ATaskState; contextId?: string } | 'works';

const textOf = (message: A2AMessage) => message.parts.map((part) => ('text' in part ? part.text : '')).join('');

/**
 * An outside agent as another program would be one: a web server of its own that speaks A2A without FLUJO's help. It
 * keeps its tasks while it is away.
 */
export async function startA2AAgent(name: string, think: (turn: AskedTurn) => AgentTurn = () => ({ answer: `${name} says yes.` })) {
  const asked: AskedTurn[] = [];
  const cancelled: string[] = [];
  const tasks = new Map<string, { id: string; contextId: string; state: A2ATaskState; text: string }>();
  const agent = { name, asked, cancelled, think, url: '', forgetsTasks: false, comeBack, goAway, finish, connect };
  let port = 0;

  const taskOf = (id: string) => {
    const { contextId, state, text } = tasks.get(id)!;
    const message = { kind: 'message', messageId: `m-${id}`, role: 'agent', parts: [{ kind: 'text', text }] };
    return {
      kind: 'task', id, contextId, status: { state, ...(text ? { message } : {}) },
      ...(state === 'completed' ? { artifacts: [{ artifactId: 'answer', parts: message.parts }] } : {}),
    };
  };

  function take(message: A2AMessage, skillId?: string) {
    const { contextId, taskId } = message;
    asked.push({ text: textOf(message), ...(contextId ? { contextId } : {}), ...(taskId ? { taskId } : {}), ...(skillId ? { skillId } : {}) });
    const turn = agent.think(asked[asked.length - 1]);
    const id = taskId ?? `task-${asked.length}`;
    const works = turn === 'works';
    tasks.set(id, {
      id,
      contextId: (!works && turn.contextId) || (contextId ?? `context-${randomUUID()}`),
      state: works ? 'working' : turn.state ?? 'completed',
      text: works ? '' : turn.answer,
    });
    return taskOf(id);
  }

  function respond(method: string, params: { id: string; message: A2AMessage; metadata?: { skillId?: string } }): object {
    if (method === 'message/send') return { result: take(params.message, params.metadata?.skillId) };
    const task = agent.forgetsTasks ? undefined : tasks.get(params.id);
    if (!task) return { error: { code: -32001, message: 'Task not found' } };
    if (method === 'tasks/cancel') {
      cancelled.push(task.id);
      task.state = 'canceled';
    }
    return { result: taskOf(task.id) };
  }

  const json = (response: ServerResponse, body: object) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const server = createServer((request, response) => {
    if (request.method === 'GET') {
      json(response, {
        protocolVersion: '0.3.0', name, url: `${agent.url}/a2a`, version: '1', description: '', capabilities: {},
        skills: [{ id: 'read', name: 'Reading', description: '', tags: [] }],
      });
      return;
    }
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      json(response, { jsonrpc: '2.0', id, ...respond(method, params) });
    });
  });

  async function comeBack(): Promise<void> {
    await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve); });
    port = (server.address() as AddressInfo).port;
    agent.url = `http://127.0.0.1:${port}`;
  }

  async function goAway(): Promise<void> {
    if (!server.listening) return;
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }

  /** Ends the newest task that still works. */
  function finish(text: string): void {
    const task = [...tasks.values()].reverse().find(({ state }) => state === 'working');
    if (!task) throw new Error(`${name} has no task that works.`);
    Object.assign(task, { state: 'completed', text });
  }

  /** Connects it to the FLUJO of this test. */
  function connect(id: string) {
    return registerA2APeer({ id, url: agent.url, name });
  }

  await comeBack();
  return agent;
}

export type A2AAgentStandIn = Awaited<ReturnType<typeof startA2AAgent>>;
