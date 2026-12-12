/**
 * Group F7 of #1701 runs as real runs, not comparisons: an unattended automation run that
 * must hand off to the right team (once only after FLUJO's reminder), and saved chats whose
 * /goal must end with the exact GOAL ACHIEVED or GOAL BLOCKED line.
 *
 * The live driver (scripts/harness-eval/real-runs.mjs) needs a throwaway FLUJO; this runs
 * the same four cases in-process through the real engine, MCP service and chat goal runtime,
 * with a stand-in model that plays every case perfectly. Every case must pass under the same
 * fixed checks the live round uses, so a case, a flow or a check that cannot pass is caught
 * here, not in a paid round.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Model } from '@/shared/types/model';
import type { Flow } from '@/shared/types/flow';
import { StorageKey } from '@/shared/types/storage';

let mockModels: Model[] = [];
const mockFlows = new Map<string, Flow>();
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => mockModels.find((model) => model.id === id) ?? null,
    loadModels: async () => mockModels,
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async (id: string) => mockFlows.get(id) ?? null, loadFlows: async () => [...mockFlows.values()] },
}));
jest.mock('@/utils/encryption/secure', () => ({ ...jest.requireActual('@/utils/encryption/secure'), isEncryptionLocked: jest.fn(async () => false) }));

import { mcpService } from '@/backend/services/mcp';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { clearChatGoal, getChatGoal, setChatGoal } from '@/backend/services/chatGoals/chatGoalRuntime';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(300_000);

type F7Case = { id: string; kind: 'handoff' | 'goal'; flow: string; input?: string; goal?: string; maxRounds?: number };
type F7Module = {
  loadF7Cases: () => { cases: F7Case[] };
  f7Flows: (caseSet: unknown, modelId: string) => Flow[];
  f7FlowId: (flow: string, modelId: string) => string;
  startF7Mcp: (caseSet: unknown) => Promise<{ url: string; setCase: (item: F7Case) => void; calls: () => unknown[]; close: () => Promise<void> }>;
  startF7Oracle: (caseSet: unknown) => Promise<{ baseUrl: string; offered: () => string[]; close: () => Promise<void> }>;
  observeConversation: (messages: unknown[]) => Record<string, unknown>;
  scoreF7: (item: F7Case, observation: unknown) => { status: string };
  F7_SERVER_NAME: string;
  GOAL_CHAT_OPENER: string;
};

const until = async (check: () => Promise<boolean>, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return true;
};

describe('group F7, run for real', () => {
  let dataDir: string;
  let previousDataDir: string | undefined;
  let oracle: Awaited<ReturnType<F7Module['startF7Oracle']>> | undefined;
  let mcp: Awaited<ReturnType<F7Module['startF7Mcp']>>;
  let f7: F7Module;

  afterAll(async () => {
    await mcpService.disconnectServer(f7?.F7_SERVER_NAME ?? 'eval-f7').catch(() => undefined);
    await mcp?.close();
    await oracle?.close();
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  it('passes every F7 case with a model that plays it perfectly, under the live checks', async () => {
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-eval-f7-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    f7 = await import(path.join(process.cwd(), 'scripts', 'harness-eval', 'f7.mjs')) as F7Module;
    const caseSet = f7.loadF7Cases();
    mcp = await f7.startF7Mcp(caseSet);

    oracle = await f7.startF7Oracle(caseSet);
    mockModels = [{ id: 'oracle', name: 'oracle', provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key', baseUrl: oracle.baseUrl } as Model];
    await saveItem(StorageKey.MODELS, mockModels);
    for (const flow of f7.f7Flows(caseSet, 'oracle')) mockFlows.set(flow.id, flow);
    await mcpService.updateServerConfig(f7.F7_SERVER_NAME, { name: f7.F7_SERVER_NAME, transport: 'streamable', serverUrl: mcp.url, disabled: false } as never, { createOnly: true });

    const failing: string[] = [];
    for (const item of caseSet.cases) {
      mcp.setCase(item);
      const conversationId = randomUUID();
      let observation: Record<string, unknown>;
      if (item.kind === 'handoff') {
        const result = await runFlow({ flowId: f7.f7FlowId('router', 'oracle'), prompt: item.input, mode: 'conversation', conversationId,
          source: 'schedule', requireApproval: false, userTurn: true });
        observation = { ...f7.observeConversation(result.messages), stalled: Boolean(result.sharedState?.stalled) };
      } else {
        await runFlow({ flowId: f7.f7FlowId('goal', 'oracle'), prompt: f7.GOAL_CHAT_OPENER, mode: 'conversation', conversationId,
          source: 'chat', requireApproval: false, userTurn: true });
        const set = await setChatGoal(conversationId, item.goal!);
        expect('goal' in set && set.goal?.state).toBe('active');
        const settled = await until(async () => (await getChatGoal(conversationId))?.state !== 'active', 120_000);
        const goal = await getChatGoal(conversationId);
        const state = await loadConversationState(conversationId);
        observation = { ...f7.observeConversation(state?.messages ?? []),
          goal: { state: settled ? goal?.state : 'active', pauseReason: goal?.pause?.reason, rounds: goal?.rounds } };
        await clearChatGoal(conversationId).catch(() => undefined);
      }
      const score = f7.scoreF7(item, observation);
      if (score.status !== 'passed') failing.push(`${item.id}: ${JSON.stringify({ score, observation, offered: oracle?.offered() })}`);
      // F7-02's stand-in hands off only after FLUJO's reminder, so the drive-forward path ran.
      if (item.id === 'F7-02') expect(observation.nudges).toBe(1);
    }
    expect(failing).toEqual([]);
    expect(mcp.calls().map((call) => (call as { name: string }).name)).toEqual(expect.arrayContaining(['get_order', 'list_invoices']));
  });
});
