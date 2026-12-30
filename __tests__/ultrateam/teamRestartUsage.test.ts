/** @jest-environment node */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { readTeam } from '@/frontend/components/Ultrateam/api';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import type { Model } from '@/shared/types/model';
import type { StatisticsUsageResponse } from '@/shared/types/statistics';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { offeredTool, STAND_IN_MODEL, startStandInModel } from '../../scripts/codex-stand-in.mjs';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@openai/codex-sdk', () => jest.requireActual('../../node_modules/@openai/codex-sdk/dist/index.js'), { virtual: true });

jest.setTimeout(60_000);

type ToolSpec = { name: string; args: Record<string, unknown> };
type ReplySpec = {
  said: string | ToolSpec[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
};
interface OpenCall {
  text: string;
  answer: (reply: ReplySpec) => void;
}

class CountedAiServer {
  private server!: Server;
  baseUrl = '';
  thinks = false;
  readonly told: string[] = [];
  private open: OpenCall[] = [];

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  async stop(): Promise<void> {
    this.open = [];
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  forgetOpen(): void {
    this.open = [];
  }

  finishAll(): void {
    this.thinks = false;
    for (const { answer } of this.open.splice(0)) {
      answer({ said: 'Done.', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    }
  }

  isThinkingAbout(needle: string): boolean {
    return this.open.some((entry) => entry.text.includes(needle));
  }

  async answer(needle: string, reply: ReplySpec): Promise<void> {
    await waitUntil(() => this.isThinkingAbout(needle), { waitingFor: `AI call matching "${needle}"` });
    const found = this.open.find((entry) => entry.text.includes(needle))!;
    this.open = this.open.filter((entry) => entry !== found);
    found.answer(reply);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      stream?: boolean;
      messages?: unknown[];
    };
    const text = JSON.stringify(body.messages ?? []);
    if (text.includes(CHAT_NAME_INSTRUCTION)) {
      this.respond(res, body.stream === true, {
        said: 'Team Chat',
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }, 0);
      return;
    }
    this.told.push(text);
    const turn = this.told.length;
    const send = (reply: ReplySpec) => this.respond(res, body.stream === true, reply, turn);
    if (this.thinks) {
      const entry: OpenCall = { text, answer: send };
      this.open.push(entry);
      res.on('close', () => {
        this.open = this.open.filter((candidate) => candidate !== entry);
      });
    } else {
      send({ said: 'Ready.', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    }
  }

  private respond(res: ServerResponse, streamed: boolean, reply: ReplySpec, turn: number): void {
    const calls = Array.isArray(reply.said)
      ? reply.said.map(({ name, args }, index) => ({
          id: `call_${turn}_${index}`,
          index,
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        }))
      : undefined;
    const content = Array.isArray(reply.said) ? null : reply.said;
    const reason = calls ? 'tool_calls' : 'stop';
    if (!streamed) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: `cmpl-${turn}`,
          object: 'chat.completion',
          created: 1,
          model: 'counted-ai',
          choices: [{ index: 0, finish_reason: reason, message: { role: 'assistant', content, ...(calls ? { tool_calls: calls } : {}) } }],
          usage: reply.usage,
        }),
      );
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta: unknown, finish: string | null, usage?: ReplySpec['usage']) => {
      res.write(
        `data: ${JSON.stringify({
          id: `cmpl-${turn}`,
          object: 'chat.completion.chunk',
          created: 1,
          model: 'counted-ai',
          choices: usage && delta === null ? [] : [{ index: 0, delta: delta ?? {}, finish_reason: finish }],
          ...(usage ? { usage } : {}),
        })}\n\n`,
      );
    };
    chunk({ role: 'assistant', content, ...(calls ? { tool_calls: calls } : {}) }, null);
    chunk({}, reason);
    chunk(null, null, reply.usage);
    res.end('data: [DONE]\n\n');
  }
}

describe('Team member token usage across a FLUJO restart in the same turn', () => {
  let flujo: RealChatServer;
  let ai: CountedAiServer;
  let page: ChatStore;
  let leavePage: () => void;
  let countedModelId = '';

  async function bootUltrateam(): Promise<void> {
    await flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam').sweepUltrateamRuntime();
  }

  async function killInMemoryTeamsForRestart(): Promise<void> {
    const map = (
      globalThis as {
        __flujoUltrateams?: Map<
          string,
          { busy: Map<string, unknown>; loops: Map<string, AbortController>; team: { close: () => Promise<void> } }
        >;
      }
    ).__flujoUltrateams;
    if (!map) return;
    for (const live of map.values()) {
      for (const [name, ctrl] of live.loops) {
        if (!live.busy.has(name)) ctrl.abort();
      }
      await live.team.close().catch(() => undefined);
    }
    map.clear();
  }

  async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
    leavePage();
    await killInMemoryTeamsForRestart();
    ai.forgetOpen();
    await flujo.restart(meanwhile);
    await bootUltrateam();
    page = createChatStore(flujo.api(), new StandInDevice().storage());
    leavePage = page.start();
  }

  async function readUsageRow(modelId: string) {
    await flujo.part<typeof import('@/backend/services/statistics')>('backend/services/statistics').flushStatisticsEvents();
    const res = await fetch('/api/statistics?view=usage&from=2025-01-01&to=2099-12-31&by=models');
    expect(res.status).toBe(200);
    const body = (await res.json()) as StatisticsUsageResponse;
    return body.rows.find((entry) => entry.id === modelId);
  }

  beforeAll(async () => {
    Object.assign(globalThis, {
      window: Object.assign(new EventTarget(), { location: new URL('http://localhost') }),
      document: Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { lang: 'en' } }),
      requestAnimationFrame: setTimeout,
      cancelAnimationFrame: clearTimeout,
    });
    ai = new CountedAiServer();
    await ai.start();
    flujo = await RealChatServer.start();
    const createModel = await fetch('/api/model', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'builder-counted',
        name: 'builder-counted',
        displayName: 'Builder Counted AI',
        provider: 'openai',
        adapter: 'openai',
        ApiKey: 'test-key',
        baseUrl: ai.baseUrl,
      } satisfies Model),
    });
    expect(createModel.status).toBe(201);
    countedModelId = ((await createModel.json()) as { id: string }).id;
    await bootUltrateam();
  });

  afterAll(async () => {
    leavePage?.();
    ai.finishAll();
    await killInMemoryTeamsForRestart();
    await flujo.close();
    await ai.stop();
  });

  beforeEach(() => {
    page = createChatStore(flujo.api(), new StandInDevice().storage());
    leavePage = page.start();
  });

  afterEach(async () => {
    leavePage();
    ai.finishAll();
    flujo.ai.thinks = false;
    flujo.ai.finishAll();
    const ultrateam = flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
    for (const team of await ultrateam.listUltrateams().catch(() => [])) {
      if (!ultrateam.hasUltrateamEnded(team)) await ultrateam.stopUltrateam(team.teamId).catch(() => null);
    }
    await flujo.rest();
  });

  it('counts tokens across earlier turns, a FLUJO restart mid-turn, and later turns without losing or doubling them', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-team-restart-usage-'));
    const projectStore = () =>
      flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
    const project = await projectStore().addProject(folder);
    try {
      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const hostAgent = newAgent('TeamUsageHost', {
        name: 'UsageHost',
        model: { id: 'played', name: 'played' },
        instructions: 'Coordinate work.',
        apps: [
          { server: 'bash', name: 'bash', tools: ['run'] },
          { server: 'filesystem', name: 'filesystem', tools: ['read_file', 'write_file'] },
        ],
      });
      await flowService.saveFlow(hostAgent);

      const teamChat = 'team-usage-restart-chat';
      flujo.ai.thinks = false;
      await flujo.api().sendMessage(teamChat, {
        clientId: 'tu-1',
        text: 'Start team work.',
        when: 'now',
        setup: {
          answerer: { kind: 'agent', id: hostAgent.id, name: hostAgent.name },
          apps: [],
          folder: { path: folder, name: path.basename(folder) },
          level: 'matters',
        },
      });
      await flujo.rest();

      flujo.ai.thinks = true;
      ai.thinks = true;
      const startRes = await fetch('/api/ultrateam', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: teamChat,
          goal: 'Run two parts and submit results',
          members: [
            { name: 'planner', role: 'lead', model: 'played' },
            { name: 'builder', role: 'builder', model: 'builder-counted' },
            { name: 'reviewer', role: 'reviewer', model: 'played' },
          ],
        }),
      });
      expect(startRes.status).toBe(201);
      const { teamId } = (await startRes.json()) as { teamId: string };

      const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
        'backend/execution/flow/handlers/toolNamespace',
      );
      const bashRunTool = encodeToolName('bash', 'run');
      const reviewed = { mode: 'review-only', reason: 'Reviewer checks it.' };

      await waitUntil(() => flujo.ai.isThinkingAbout('You lead this team.'), { waitingFor: 'planner first turn' });
      await flujo.ai.goOn('You lead this team.', [
        { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
        {
          name: 'factory_assign',
          args: {
            taskId: 'part-1',
            assignee: 'builder',
            parentTask: 'goal',
            problem: 'Finish first part',
            acceptance: 'First part submitted.',
            verificationPolicy: reviewed,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('part-1'), { waitingFor: 'planner finish first assignment' });
      await flujo.ai.goOn('part-1', 'Assigned part-1.');

      await ai.answer('You are builder', {
        said: [{ name: 'factory_workflow', args: { action: 'claim', taskId: 'part-1' } }],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      });
      await ai.answer('part-1', {
        said: [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'part-1',
              submissionId: 'sub-part-1',
              summary: 'First part ready',
              files: [{ path: 'part1.txt', content: 'ONE' }],
            },
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
      });
      await ai.answer('sub-part-1', {
        said: 'Submitted part-1.',
        usage: { prompt_tokens: 150, completion_tokens: 30, total_tokens: 180 },
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('You are reviewer'), { waitingFor: 'reviewer checks part-1' });
      await flujo.ai.goOn('You are reviewer', [
        { name: 'factory_review', args: { candidateId: 'sub-part-1', accepted: false, rationale: 'Run command too.' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Run command too.'), { waitingFor: 'reviewer finishes part-1' });
      await flujo.ai.goOn('Run command too.', 'Sent part-1 back for command.');

      const outFile = path.join(folder, 'after-restart.txt').replaceAll('\\', '/');
      await ai.answer('You were woken up', {
        said: [
          {
            name: bashRunTool,
            args: { command: `node -e "require('node:fs').writeFileSync('${outFile}', 'OK')"` },
          },
        ],
        usage: { prompt_tokens: 110, completion_tokens: 35, total_tokens: 145 },
      });

      await waitUntil(
        async () =>
          (await flujo.api().needsYou()).matters.some(
            (m) => m.chat === teamChat && m.kind === 'approval' && Boolean(m.helper),
          ),
        { waitingFor: 'builder approval before restart' },
      );
      const beforeMatter = (await flujo.api().needsYou()).matters.find(
        (m) => m.chat === teamChat && m.kind === 'approval' && Boolean(m.helper),
      )!;
      const builderConvId = beforeMatter.helper!;

      await waitUntil(async () => {
        const raw = await fs.readFile(flujo.inDb('conversations', `${builderConvId}.json`), 'utf8').catch(() => '{}');
        const parsed = JSON.parse(raw) as { pendingInputs?: unknown[]; pendingToolCalls?: unknown[] };
        return (parsed.pendingInputs?.length ?? 0) + (parsed.pendingToolCalls?.length ?? 0) > 0;
      }, { waitingFor: 'builder approval saved on disk' });

      await restartFlujo();
      flujo.ai.thinks = true;
      ai.thinks = true;

      const afterMatter = (await flujo.api().needsYou()).matters.find(
        (m) => m.chat === teamChat && m.kind === 'approval',
      )!;
      expect(afterMatter).toBeDefined();
      await flujo.api().answerMatter(afterMatter.id, { action: 'approve' });

      await waitUntil(
        async () => (await fs.readFile(outFile, 'utf8').catch(() => '')) === 'OK',
        { waitingFor: 'approved command to run after restart' },
      );

      await ai.answer('after-restart.txt', {
        said: [
          {
            name: 'factory_submit_workspace',
            args: {
              taskId: 'part-1',
              submissionId: 'sub-part-2',
              summary: 'Command ran',
              files: [{ path: 'result.txt', content: 'OK' }],
            },
          },
        ],
        usage: { prompt_tokens: 210, completion_tokens: 70, total_tokens: 280 },
      });
      await ai.answer('sub-part-2', {
        said: 'Submitted part-2.',
        usage: { prompt_tokens: 310, completion_tokens: 90, total_tokens: 400 },
      });

      await waitUntil(() => flujo.ai.isThinkingAbout('You were woken up'), { waitingFor: 'reviewer checks part-2' });

      await waitUntil(async () => {
        const { team } = await readTeam(teamId);
        return team.members.find((m) => m.name === 'builder')?.turns === 2;
      }, { waitingFor: 'builder second turn counted' });

      const { team } = await readTeam(teamId);
      const builderMember = team.members.find((m) => m.name === 'builder');
      const usageRow = await readUsageRow(countedModelId);

      expect(builderMember?.turns).toBe(2);
      expect(builderMember?.usage).toEqual({ inputTokens: 880, outputTokens: 245 });
      expect(usageRow?.usage).toMatchObject({ inputTokens: 880, outputTokens: 245 });
    } finally {
      ai.finishAll();
      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      await projectStore().removeProject(project).catch(() => null);
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => null);
    }
  });

  it('counts tokens a Codex team member uses after a FLUJO restart in the same turn in member usage and in Usage', async () => {
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-team-codex-restart-'));
    const outFile = path.join(folder, 'codex-after-restart.txt').replaceAll('\\', '/');
    let stage = 0;
    const standIn = await startStandInModel({
      inputTokens: (call: number) => 100 * call,
      reply: (body: { input?: unknown }) => {
        const text = JSON.stringify(body?.input ?? []);
        if (text.includes(CHAT_NAME_INSTRUCTION)) return { text: 'Codex Team' };
        if (stage === 0) {
          stage = 1;
          const wf = offeredTool(body, 'factory_workflow')!;
          return { toolCall: { ...wf, arguments: { action: 'claim', taskId: 'part-1' } } };
        }
        if (stage === 1) {
          stage = 2;
          const sub = offeredTool(body, 'factory_submit_workspace')!;
          return {
            toolCall: {
              ...sub,
              arguments: {
                taskId: 'part-1',
                submissionId: 'sub-c1',
                summary: 'Part 1 done',
                files: [{ path: 'c1.txt', content: '1' }],
              },
            },
          };
        }
        if (stage === 2) {
          stage = 3;
          return { text: 'Finished part-1.' };
        }
        if (stage === 3) {
          stage = 4;
          const run = offeredTool(body, 'run')!;
          return {
            toolCall: {
              ...run,
              arguments: { command: `node -e "require('node:fs').writeFileSync('${outFile}', 'OK')"` },
            },
          };
        }
        if (stage === 4) {
          stage = 5;
          const wf = offeredTool(body, 'factory_workflow')!;
          return { toolCall: { ...wf, arguments: { action: 'next' } } };
        }
        if (stage === 5) {
          stage = 6;
          const sub = offeredTool(body, 'factory_submit_workspace')!;
          return {
            toolCall: {
              ...sub,
              arguments: {
                taskId: 'part-1',
                submissionId: 'sub-c2',
                summary: 'Part 1 revised',
                files: [{ path: 'c2.txt', content: '2' }],
              },
            },
          };
        }
        stage = 7;
        return { text: 'Finished part-2.' };
      },
    });
    const projectStore = () =>
      flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
    const project = await projectStore().addProject(folder);
    try {
      const createCodex = await fetch('/api/model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'builder-codex',
          name: STAND_IN_MODEL,
          displayName: 'Builder Codex AI',
          provider: 'codex',
          adapter: 'codex-cli',
          ApiKey: 'test-key',
          baseUrl: `http://127.0.0.1:${standIn.port}/v1`,
        } satisfies Model),
      });
      expect(createCodex.status).toBe(201);
      const codexModelId = ((await createCodex.json()) as { id: string }).id;

      const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
      const hostAgent = newAgent('TeamCodexHost', {
        name: 'CodexHost',
        model: { id: 'played', name: 'played' },
        instructions: 'Coordinate work.',
        apps: [{ server: 'bash', name: 'bash', tools: ['run'] }],
      });
      await flowService.saveFlow(hostAgent);

      const teamChat = 'team-codex-restart-chat';
      flujo.ai.thinks = false;
      await flujo.api().sendMessage(teamChat, {
        clientId: 'tc-1',
        text: 'Start codex team.',
        when: 'now',
        setup: {
          answerer: { kind: 'agent', id: hostAgent.id, name: hostAgent.name },
          apps: [],
          folder: { path: folder, name: path.basename(folder) },
          level: 'matters',
        },
      });
      await flujo.rest();

      flujo.ai.thinks = true;
      const startRes = await fetch('/api/ultrateam', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId: teamChat,
          goal: 'Complete two codex parts',
          members: [
            { name: 'planner', role: 'lead', model: 'played' },
            { name: 'builder', role: 'builder', model: codexModelId },
            { name: 'reviewer', role: 'reviewer', model: 'played' },
          ],
        }),
      });
      expect(startRes.status).toBe(201);
      const { teamId } = (await startRes.json()) as { teamId: string };
      const reviewed = { mode: 'review-only', reason: 'Reviewer checks it.' };

      await waitUntil(() => flujo.ai.isThinkingAbout('You lead this team.'), { waitingFor: 'planner first turn' });
      await flujo.ai.goOn('You lead this team.', [
        { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
        {
          name: 'factory_assign',
          args: {
            taskId: 'part-1',
            assignee: 'builder',
            parentTask: 'goal',
            problem: 'Finish part 1',
            acceptance: 'Part 1 submitted.',
            verificationPolicy: reviewed,
          },
        },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('part-1'), { waitingFor: 'planner assigned part-1' });
      await flujo.ai.goOn('part-1', 'Assigned part-1.');

      await waitUntil(
        async () => (await readTeam(teamId)).team.members.find((m) => m.name === 'builder')?.turns === 1,
        { waitingFor: 'codex builder turn 1 completed' },
      );
      await waitUntil(() => flujo.ai.isThinkingAbout('You are reviewer'), { waitingFor: 'reviewer checks part-1' });
      const usageAfterTurn1 = await readUsageRow(codexModelId);
      expect(usageAfterTurn1?.usage.inputTokens).toBe(600);
      expect(usageAfterTurn1?.usage.outputTokens).toBe(54);

      await flujo.ai.goOn('You are reviewer', [
        { name: 'factory_review', args: { candidateId: 'sub-c1', accepted: false, rationale: 'Run codex command too.' } },
      ]);
      await waitUntil(() => flujo.ai.isThinkingAbout('Run codex command too.'), { waitingFor: 'reviewer done part-1' });
      await flujo.ai.goOn('Run codex command too.', 'Sent part-1 back for command.');

      await waitUntil(
        async () =>
          (await flujo.api().needsYou()).matters.some(
            (m) => m.chat === teamChat && m.kind === 'approval' && Boolean(m.helper),
          ),
        { waitingFor: 'codex builder approval before restart' },
      );
      const beforeMatter = (await flujo.api().needsYou()).matters.find(
        (m) => m.chat === teamChat && m.kind === 'approval' && Boolean(m.helper),
      )!;
      const builderConvId = beforeMatter.helper!;

      await waitUntil(async () => {
        const raw = await fs.readFile(flujo.inDb('conversations', `${builderConvId}.json`), 'utf8').catch(() => '{}');
        const parsed = JSON.parse(raw) as { pendingInputs?: unknown[]; pendingToolCalls?: unknown[] };
        return (parsed.pendingInputs?.length ?? 0) + (parsed.pendingToolCalls?.length ?? 0) > 0;
      }, { waitingFor: 'codex builder approval saved on disk' });

      await restartFlujo(async () => {
        await fs.rm(path.join(flujo.inDb('codex-runtime'), 'sessions'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      });
      flujo.ai.thinks = true;

      const afterMatter = (await flujo.api().needsYou()).matters.find(
        (m) => m.chat === teamChat && m.kind === 'approval',
      )!;
      expect(afterMatter).toBeDefined();
      await flujo.api().answerMatter(afterMatter.id, { action: 'approve' });

      await waitUntil(
        async () => (await fs.readFile(outFile, 'utf8').catch(() => '')) === 'OK',
        { waitingFor: 'codex approved command to run after restart' },
      );

      await waitUntil(() => flujo.ai.isThinkingAbout('You were woken up'), { waitingFor: 'reviewer checks part-2' });
      await waitUntil(async () => {
        const { team } = await readTeam(teamId);
        return team.members.find((m) => m.name === 'builder')?.turns === 2;
      }, { waitingFor: 'codex builder turn 2 counted' });

      const { team } = await readTeam(teamId);
      const builderMember = team.members.find((m) => m.name === 'builder');
      const usageAfterTurn2 = await readUsageRow(codexModelId);

      expect(usageAfterTurn2?.usage.unreportedCalls ?? 0).toBe(0);
      expect(usageAfterTurn2?.usage.inputTokens).toBeGreaterThan(600);
      expect(usageAfterTurn2?.usage.outputTokens).toBe(108);
      expect(builderMember?.usage).toEqual({
        inputTokens: usageAfterTurn2?.usage.inputTokens,
        outputTokens: 108,
      });
    } finally {
      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      await standIn.close();
      await projectStore().removeProject(project).catch(() => null);
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => null);
    }
  });

  it('does not double-count recovered log usage in withLoggedMessages or legacy replaced seats across a paused restart', async () => {
    const convLog = flujo.part<typeof import('@/backend/execution/flow/conversationLog')>(
      'backend/execution/flow/conversationLog',
    );
    const convId = 'log-view-no-double-count';
    const writerState = {
      conversationId: convId,
      status: 'running' as const,
      messages: [{ id: 'u-1', role: 'user' as const, content: 'Hello', timestamp: 1 }],
      usage: { promptTokens: 100, completionTokens: 40, totalTokens: 140, costUsd: 0, byNode: {} },
    };
    await convLog.appendRawForState(writerState as never, [
      { type: 'message', message: writerState.messages[0], messageOrigin: 'input' },
      {
        type: 'message',
        message: {
          id: 'a-1',
          role: 'assistant',
          content: 'World',
          timestamp: 2,
          usage: { promptTokens: 200, completionTokens: 80, totalTokens: 280 },
        },
        messageOrigin: 'internal',
      },
    ]);
    await convLog.flushConversationLog(convId);

    const staleSnapshot = {
      conversationId: convId,
      status: 'running' as const,
      messages: [{ id: 'u-1', role: 'user' as const, content: 'Hello', timestamp: 1 }],
      usage: { promptTokens: 100, completionTokens: 40, totalTokens: 140, costUsd: 0, byNode: {} },
    };
    const view1 = await convLog.withLoggedMessages(staleSnapshot as never);
    const view2 = await convLog.withLoggedMessages(staleSnapshot as never);
    expect(view1.usage?.promptTokens).toBe(300);
    expect(view2.usage?.promptTokens).toBe(300);
    expect(staleSnapshot.usage.promptTokens).toBe(100);
    await convLog.recoverMessagesFromLog(staleSnapshot as never);
    expect(staleSnapshot.usage.promptTokens).toBe(300);

    const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-team-legacy-paused-'));
    const projectStore = () =>
      flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
    const project = await projectStore().addProject(folder);
    try {
      const { persistConversationState } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>(
        'backend/execution/flow/persistConversationState',
      );
      const ultrateam = () => flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
      const teamStore = () =>
        flujo.part<typeof import('@/backend/services/ultrateam/teamStore')>('backend/services/ultrateam/teamStore');

      flujo.ai.thinks = true;
      ai.thinks = true;
      const startRes = await fetch('/api/ultrateam', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Legacy Replaced Seat Team',
          goal: 'Preserve legacy seat usage',
          members: [
            { name: 'planner', role: 'lead', model: 'played' },
            { name: 'builder', role: 'builder', model: 'builder-counted' },
            { name: 'reviewer', role: 'reviewer', model: 'played' },
          ],
        }),
      });
      expect(startRes.status).toBe(201);
      const { teamId } = (await startRes.json()) as { teamId: string };
      await waitUntil(() => flujo.ai.isThinkingAbout('You lead this team.'), { waitingFor: 'planner turn' });
      await flujo.ai.goOn('You lead this team.', 'Holding.');
      await ultrateam().pauseUltrateam(teamId);

      const formerConvId = 'legacy-former-conv';
      const currentConvId = 'legacy-current-conv';
      await persistConversationState(`conversations/${formerConvId}` as never, {
        conversationId: formerConvId,
        status: 'completed',
        messages: [{ id: 'f1', role: 'user', content: "The team's goal: Preserve legacy seat usage", timestamp: 1 }],
        usage: { promptTokens: 400, completionTokens: 100, totalTokens: 500, costUsd: 0, byNode: {} },
      } as never);
      await persistConversationState(`conversations/${currentConvId}` as never, {
        conversationId: currentConvId,
        status: 'completed',
        messages: [{ id: 'c1', role: 'user', content: "The team's goal: Preserve legacy seat usage", timestamp: 2 }],
        usage: { promptTokens: 300, completionTokens: 80, totalTokens: 380, costUsd: 0, byNode: {} },
      } as never);

      await teamStore().mutateUltrateam(teamId, (current) => ({
        ...current,
        status: 'paused',
        pausedBy: 'person',
        members: current.members.map((member) =>
          member.name !== 'builder'
            ? member
            : {
                ...member,
                childConversationId: currentConvId,
                turns: 2,
                occupantTurns: 1,
                occupantUsage: undefined,
                usage: { inputTokens: 700, outputTokens: 180 },
                formerOccupants: [
                  { childConversationId: formerConvId, turns: 1, endedAt: 1, reason: 'replaced' },
                ],
              },
        ),
      }));

      await restartFlujo();

      const afterBoot = await teamStore().loadUltrateam(teamId);
      const bootedBuilder = afterBoot?.members.find((m) => m.name === 'builder');
      expect(bootedBuilder?.usage).toEqual({ inputTokens: 700, outputTokens: 180 });
      expect(bootedBuilder?.occupantUsage).toEqual({ inputTokens: 300, outputTokens: 80 });

      const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>(
        'backend/execution/flow/loadConversationState',
      );
      const liveConv = (await loadConversationState(currentConvId))!;
      liveConv.usage = { promptTokens: 450, completionTokens: 120, totalTokens: 570, costUsd: 0, byNode: {} };
      await persistConversationState(`conversations/${currentConvId}` as never, liveConv);

      await ultrateam().resumeUltrateam(teamId);
      const afterResume = await teamStore().loadUltrateam(teamId);
      const resumedBuilder = afterResume?.members.find((m) => m.name === 'builder');
      expect(resumedBuilder?.usage).toEqual({ inputTokens: 850, outputTokens: 220 });
      expect(resumedBuilder?.occupantUsage).toEqual({ inputTokens: 450, outputTokens: 120 });
    } finally {
      ai.finishAll();
      flujo.ai.thinks = false;
      flujo.ai.finishAll();
      await projectStore().removeProject(project).catch(() => null);
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => null);
    }
  });
});
