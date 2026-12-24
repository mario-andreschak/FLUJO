import { createHash, randomUUID } from 'node:crypto';
import type { FactoryTeam, FactoryTeamMember } from 'flujo-factory/team';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { approvalSettingNow } from '@/backend/execution/flow/approvalSetting';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { findParentStep } from '@/backend/execution/flow/helperAgents/helperFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { createLiveToolApproval, requireApprovalOf, ToolApprovalUnavailableError, ToolApprovalWaitExpiredError } from '@/backend/execution/flow/toolApprovalGate';
import type { SharedState } from '@/backend/execution/flow/types';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import type { UltrateamViewTask } from '@/shared/types/ultrateam';
import { loadUltrateam } from './teamStore';

/**
 * Runs the tests a team's lead declared for a task (FACTORY calls them gates), once the reviewer accepted the hand-in
 * (#1965). Only the board's supervisor may run them, and FLUJO is that supervisor: no member can. FACTORY runs each one
 * on a fresh copy of the handed-in files and keeps the result, so a run outlives a restart of FLUJO.
 */

const log = createLogger('backend/services/ultrateam/teamGates');

const LOOK_MS = 1_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** Runs without a result before the lead hears about it. */
const LOST_RUNS_BEFORE_NOTE = 2;
/** The end of a failed test's output in the builder's message; the whole output stays on the board. */
const OUTPUT_CHARACTERS = 6_000;

interface Gate { id: string; command: string; args: string[]; scope: string; timeoutMs?: number }
interface GateResult { runId: string; outcome: string; reason?: string | null; diagnosticsRef: string }
export interface GatedTask {
  taskId: string;
  assignee: string;
  status: string;
  gates?: Gate[];
  candidate?: { id: string } | null;
  verifications?: GateResult[];
}
interface RunState { status: string; result?: GateResult }
interface DueGate { task: GatedTask; gate: Gate; key: string; chat: SharedState; asks: boolean }

function commandLine(gate: Gate): string {
  return [gate.command === '$node' ? 'node' : gate.command, ...gate.args].join(' ');
}

/** The stable start of the names of a gate's runs on one hand-in. */
function runNames(candidateId: string, gateId: string): string {
  return `tests-${createHash('sha256').update(JSON.stringify([candidateId, gateId])).digest('hex').slice(0, 24)}`;
}

/** Why a member's call about tests cannot work, in words it can act on; undefined when it can. */
export function unusableTests(toolName: string, args: Record<string, unknown>): string | undefined {
  if (toolName === 'factory_verification' && args.action !== 'capture') {
    return 'FLUJO runs a task\'s tests by itself once the reviewer accepted the hand-in. You need not start them: you are woken when there is something to do for you.';
  }
  const given = toolName === 'factory_assign' ? args : toolName === 'factory_workflow' && args.action === 'create' ? args.input : undefined;
  const gates = given && typeof given === 'object' ? (given as { gates?: unknown }).gates : undefined;
  if (!Array.isArray(gates)) return undefined;
  const advice = (gates as Array<Partial<Gate> | null>).flatMap((gate) => [
    ...(gate?.scope !== undefined && gate.scope !== 'development'
      ? [`FLUJO runs tests with the scope "development" only, so the test "${gate.id}" would never run. Write scope "development".`] : []),
    ...(gate && gate.timeoutMs === undefined
      ? [`Give the test "${gate.id}" a timeoutMs (the longest it may take, in milliseconds), so the task goes on when the test hangs.`] : []),
  ]);
  return advice.length ? `The task was not given out. ${advice.join(' ')}` : undefined;
}

/** Tests run on handed-in files, so work with tests cannot be handed in as a Git commit. */
export async function unusableHandIn(handle: Pick<FactoryTeamMember, 'call'>, toolName: string, args: Record<string, unknown>): Promise<string | undefined> {
  if (toolName !== 'factory_workflow' || args.action !== 'submit') return undefined;
  const source = (args.input as { source?: { kind?: string } } | undefined)?.source;
  if (!source || source.kind === 'workspace') return undefined;
  const task = await handle.call('factory_workflow', { action: 'get', taskId: args.taskId }) as GatedTask;
  return task.gates?.length ? 'This task has tests, and FLUJO runs them on the files you hand in, not on a Git commit. Hand in with factory_submit_workspace instead.' : undefined;
}

/** Whether the chat's own agent can run commands: then its team's tests give it nothing it does not have. */
async function runsCommands(chat: SharedState): Promise<boolean> {
  const flow = chat.flowSnapshot ?? await flowService.getFlow(chat.flowId) ?? undefined;
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) return false;
  const commandTool: Record<string, string> = { bash: 'run', flujo: 'call_mcp_tool' };
  return (findParentStep(flow, [chat.currentNodeId])?.servers ?? []).some((server) => {
    const config = configs.find((candidate) => candidate.name === server.name);
    const tool = config?.transport === 'stdio' ? commandTool[shippedDescriptorForConfig(config)?.defaultName ?? ''] : undefined;
    return tool !== undefined && (!server.tools || server.tools.includes(tool));
  });
}

export class TeamGates {
  private readonly ended = new AbortController();
  private readonly root: FactoryTeamMember;
  private due = false;
  private looking = false;
  private current: { taskId: string; state: 'asking' | 'running' } | undefined;
  /** The person's answers, by hand-in and test: a yes also covers a run that has to start again. */
  private readonly answers = new Map<string, boolean>();
  private readonly lost = new Map<string, { times: number; notBefore: number }>();

  constructor(private readonly teamId: string, team: FactoryTeam, private readonly chatWasStopped: () => Promise<unknown>) {
    this.root = team.supervisor();
  }

  /** Runs what is waiting, one test after the other. Safe to call any number of times. */
  readonly look = bindToCurrentWorkspace((): void => {
    this.due = true;
    if (this.looking) return;
    this.looking = true;
    void this.runAll()
      .catch((error) => log.warn('Could not run a team\'s tests; the next sweep tries again', { teamId: this.teamId, error }))
      .finally(() => { this.looking = false; });
  });

  /** The person set the team going again: tests they did not allow are asked about once more. */
  lookAgain(): void {
    for (const [key, allowed] of this.answers) if (!allowed) this.answers.delete(key);
    this.look();
  }

  stop(): void {
    this.ended.abort();
  }

  /** What happens right now with the tests of a task that waits for them. */
  stateOf(task: GatedTask): NonNullable<UltrateamViewTask['tests']> {
    if (this.current?.taskId === task.taskId) return this.current.state;
    return task.gates?.some((gate) => this.answers.get(runNames(task.candidate!.id, gate.id)) === false) ? 'declined' : 'waiting';
  }

  private async runAll(): Promise<void> {
    while (this.due && !this.ended.signal.aborted) {
      this.due = false;
      for (let next = await this.next(); next && !this.ended.signal.aborted; next = await this.next()) {
        try { await this.settle(next); } finally { this.current = undefined; }
      }
    }
  }

  private async working(): Promise<{ conversationId: string; lead: string } | undefined> {
    const record = await loadUltrateam(this.teamId);
    if (record?.status !== 'working') return undefined;
    return { conversationId: record.conversationId, lead: record.members.find((member) => member.role === 'lead')!.name };
  }

  private async next(): Promise<DueGate | undefined> {
    const team = await this.working();
    if (!team) return undefined;
    const { tasks } = await this.root.call('factory_workflow', { action: 'list' }) as { tasks: GatedTask[] };
    const waiting = tasks.filter((task) => task.status === 'verification' && task.candidate).flatMap((task) => (task.gates ?? []).map((gate) => ({
      task, gate, key: runNames(task.candidate!.id, gate.id),
    }))).filter(({ task, key }) => !task.verifications?.some((result) => result.runId.startsWith(key)) && Date.now() >= (this.lost.get(key)?.notBefore ?? 0));
    if (waiting.length === 0) return undefined;
    if ((await this.root.call('factory_status') as { control?: { status?: string } }).control?.status === 'paused') return undefined;
    const chat = getConversationStates().get(team.conversationId) ?? await loadConversationState(team.conversationId);
    if (!chat) return undefined;
    const asks = approvalSettingNow(team.conversationId, requireApprovalOf(chat.requireApproval)) || !await runsCommands(chat);
    const found = waiting.find(({ key }) => !asks || this.answers.get(key) !== false);
    return found && { ...found, chat, asks };
  }

  private async settle(due: DueGate): Promise<void> {
    const { task, gate, key } = due;
    if (due.asks && !this.answers.has(key) && !await this.wasStarted(key)) {
      this.current = { taskId: task.taskId, state: 'asking' };
      await this.ask(due);
      return;
    }
    this.current = { taskId: task.taskId, state: 'running' };
    const times = (this.lost.get(key)?.times ?? 0) + 1;
    let state: RunState | undefined;
    let problem: string | undefined;
    try {
      state = await this.run(task, gate, `${key}-${times}`);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (this.ended.signal.aborted) return;
    if (state?.result) {
      this.lost.delete(key);
      if (state.result.outcome !== 'passed') await this.tellBuilder(task, gate, state.result);
      return;
    }
    const team = await this.working();
    if (!team) return;
    log.warn('A team\'s test ended without a result; it is started again', { teamId: this.teamId, taskId: task.taskId, gate: gate.id, times, problem });
    this.lost.set(key, { times, notBefore: times < LOST_RUNS_BEFORE_NOTE ? 0 : Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (times - LOST_RUNS_BEFORE_NOTE)) });
    if (times === LOST_RUNS_BEFORE_NOTE) {
      await this.tell(team.lead, task.taskId, `The test "${gate.id}" of ${task.taskId} ended ${times} times without a result${problem ? `: ${problem}` : '. The program that runs it stopped before it was done.'} FLUJO keeps starting it again by itself, and ${task.taskId} waits for it. You need not do anything; tell the person (recipient root) if the team cannot go on without it.`);
    }
  }

  /** After a restart a test may have been started already: the person allowed it then. */
  private async wasStarted(key: string): Promise<boolean> {
    return this.root.call('factory_verification', { action: 'reconcile', runId: `${key}-1` }).then(() => true, () => false);
  }

  private async ask({ task, gate, key, chat }: DueGate): Promise<void> {
    const conversationId = chat.approvalConversationId ?? chat.conversationId!;
    const approve = createLiveToolApproval({ conversationId, requireApproval: true, onApprovalRequired: chat.onApprovalRequired, signal: this.ended.signal })!;
    let allowed: boolean;
    try {
      allowed = await approve({ id: `${key}-${randomUUID()}`, name: 'run_tests', args: { task: task.taskId, command: commandLine(gate) } });
    } catch (error) {
      if (error instanceof ToolApprovalWaitExpiredError || this.ended.signal.aborted) return;
      if (!(error instanceof ToolApprovalUnavailableError)) throw error;
      allowed = false;
    }
    if (!allowed && getConversationStates().get(chat.conversationId!)?.isCancelled) {
      await this.chatWasStopped();
      return;
    }
    this.answers.set(key, allowed);
    if (allowed) return;
    const team = await this.working();
    if (team) await this.tell(team.lead, task.taskId, `The person did not allow the test "${gate.id}" (${commandLine(gate)}), so ${task.taskId} cannot be accepted yet. FLUJO asks again when the team is paused and resumed. Tell the person (recipient root) what the test is for.`);
  }

  private async run(task: GatedTask, gate: Gate, runId: string): Promise<RunState> {
    const overdue = gate.timeoutMs ? Date.now() + 2 * gate.timeoutMs + RETRY_BASE_MS : Infinity;
    const reconcile = () => this.root.call('factory_verification', { action: 'reconcile', runId }) as Promise<RunState>;
    let state = await this.root.call('factory_verification', { action: 'start', candidateId: task.candidate!.id, gateId: gate.id, runId }) as RunState;
    while (state.status === 'running' && Date.now() < overdue && !this.ended.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
      state = await reconcile();
    }
    // The program may have written its result and ended between the two checks FACTORY makes.
    return state.status === 'unknown' ? reconcile() : state;
  }

  private async tellBuilder(task: GatedTask, gate: Gate, result: GateResult): Promise<void> {
    const output = await this.readOutput(result.diagnosticsRef).catch(() => '');
    const shown = output.length > OUTPUT_CHARACTERS ? `…${output.slice(-OUTPUT_CHARACTERS)}` : output;
    await this.tell(task.assignee, task.taskId, [
      `The reviewer accepted ${task.taskId}, but its test "${gate.id}" ${result.outcome === 'timed_out' ? 'took too long and was stopped' : 'failed'}: ${commandLine(gate)}. ${result.reason ?? ''}`.trim(),
      ...(shown ? [`Its output:\n${shown}`] : []),
      `Fix it and hand in again. The test sees only the files you hand in. The whole output: factory_artifact {action:"read", ref:"${result.diagnosticsRef}"} (base64).`,
    ].join('\n\n'));
  }

  private async readOutput(ref: string): Promise<string> {
    const parts: Buffer[] = [];
    let offset = 0;
    for (let done = false; !done;) {
      const chunk = await this.root.call('factory_artifact', { action: 'read', ref, offset }) as { data: string; done: boolean };
      const bytes = Buffer.from(chunk.data, 'base64');
      parts.push(bytes);
      offset += bytes.length;
      done = chunk.done || bytes.length === 0;
    }
    const { stdout, stderr, error } = JSON.parse(Buffer.concat(parts).toString('utf8')) as { stdout?: string; stderr?: string; error?: string };
    return [stdout, stderr, error].map((text) => text?.trim()).filter(Boolean).join('\n');
  }

  private async tell(recipient: string, taskId: string, text: string): Promise<void> {
    await this.root.call('factory_message', { recipient, taskId, kind: 'progress', text })
      .catch((error) => log.warn('Could not tell a team member about its tests', { teamId: this.teamId, recipient, taskId, error }));
  }
}
