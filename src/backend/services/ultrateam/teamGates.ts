import { createHash } from 'node:crypto';
import path from 'node:path';
import type { BesideMember, BesideTeam } from 'flujo-factory/team';
import { contentDigest, type VerificationGate } from 'flujo-factory/workflows';
import { createLogger } from '@/utils/logger';
import type { WindowsProgram } from '../../../../bin/process-tree.mjs';
import { bindToCurrentWorkspace } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { approvalLevelNow, approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { findParentStep } from '@/backend/execution/flow/helperAgents/helperFlow';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { createLiveToolApproval, ToolApprovalUnavailableError } from '@/backend/execution/flow/toolApprovalGate';
import type { SharedState } from '@/backend/execution/flow/types';
import { agentOfChat } from '@/backend/execution/flow/chatSetup/agentOfChat';
import { continueWorkOf } from '@/backend/services/accounts/context';
import { mayStartHostProgram } from '@/backend/services/accounts/hostAccess';
import { askedAboutAction } from '@/backend/services/approvals/askedCall';
import { findProgramWithoutShell } from '@/backend/services/fleet/programCheck';
import { mcpService } from '@/backend/services/mcp';
import { shippedDescriptorForConfig } from '@/backend/services/mcp/shippedServers';
import type { AskedCall } from '@/shared/types/approval';
import type { UltrateamViewTask } from '@/shared/types/ultrateam';
import { loadUltrateam, mutateUltrateam, type TestAnswer, type UltrateamRecord } from './teamStore';
import { endLeftPrograms, endRunner, programsOfRunner } from './testPrograms';

/**
 * Runs the tests a team's lead declared for a task (FACTORY calls them gates), once the reviewer accepted the hand-in
 * (#1965). Only the board's supervisor may run them, and FLUJO is that supervisor: no member can. FACTORY runs each one
 * on a fresh copy of the handed-in files and keeps the result, so a run outlives a restart of FLUJO.
 */

const log = createLogger('backend/services/ultrateam/teamGates');

const RUN_TESTS = 'run_tests';
const LOOK_MS = 1_000;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** Runs without a result before the lead hears about it. */
const LOST_RUNS_BEFORE_NOTE = 2;
/** The end of a failed test's output in the builder's message; the whole output stays on the board. */
const OUTPUT_CHARACTERS = 6_000;

const NO_RIGHT = 'The person this team works for may not run programs or read folders on this computer.';

type Gate = VerificationGate;
interface GateResult { runId: string; gateDigest: string; outcome: string; reason?: string | null; diagnosticsRef: string }
export interface GatedTask {
  taskId: string;
  assignee: string | null;
  status: string;
  gates?: Gate[];
  candidate?: { id: string; source?: { kind?: string } } | null;
  verifications?: GateResult[];
}
interface RunState { status: string; result?: GateResult }
interface DueGate { task: GatedTask; gate: Gate; key: string; chat: SharedState; asks?: AskedCall }
/** What goes on for one hand-in. `outdated` ends its question or its run once the hand-in or that test no longer counts. */
interface TestWork { gate: Gate; state: 'waiting' | 'asking' | 'running'; outdated: AbortController }

export function commandLine(gate: Gate): string {
  return [gate.command === '$node' ? 'node' : gate.command, ...gate.args].join(' ');
}

/** Whether the task still has this hand-in and this test: a new text, new tests or taking the task back ends that. */
function countsFor(task: GatedTask, candidateId: string, gate: Gate): boolean {
  return task.candidate?.id === candidateId && task.status !== 'cancelled' && Boolean(task.gates?.some((now) => contentDigest(now) === contentDigest(gate)));
}

/** The stable start of the names of a gate's runs on the task's hand-in. A changed test may keep its id, but not the runs and answers of the one before; an unchanged one keeps them, whatever happens to the others. */
function runNames(task: GatedTask, gate: Gate): string {
  return `tests-${createHash('sha256').update(JSON.stringify([task.candidate!.id, contentDigest(gate)])).digest('hex').slice(0, 24)}`;
}

/**
 * How to write a test's command. Tests start without a shell and without the project's installed packages, so what
 * works in a terminal (`npm test`) may not start here.
 */
export const TEST_COMMANDS = 'A test starts without a shell and sees only the handed-in files (no node_modules): use the command "$node" (Node.js itself) with args such as ["--test","page.test.mjs"], not npm or npx, which do not start this way on Windows.';

/** The program a test names when it cannot be started on this computer. One inside the handed-in files is theirs to bring. */
async function missingProgram(command: string): Promise<string | undefined> {
  if (command === '$node' || (/[\\/]/.test(command) && !path.isAbsolute(command))) return undefined;
  return await findProgramWithoutShell(command) ? undefined : command;
}

/** Why a member's call about tests cannot work, in words it can act on; undefined when it can. */
export async function unusableTests(toolName: string, args: Record<string, unknown>): Promise<string | undefined> {
  if (toolName === 'factory_verification' && args.action === 'capture' && !await mayStartHostProgram()) {
    return `${NO_RIGHT} Hand in files with factory_submit_workspace instead.`;
  }
  if (toolName === 'factory_verification' && args.action !== 'capture') {
    return 'FLUJO runs a task\'s tests by itself once the reviewer accepted the hand-in. You need not start them: you are woken when there is something to do for you.';
  }
  const { given, refused } = givenTests(toolName, args);
  const advice: string[] = [];
  for (const gate of given.flatMap((task) => Array.isArray(task?.gates) ? task.gates as Array<Partial<Gate> | null> : [])) {
    if (gate && gate.timeoutMs === undefined) advice.push(`Give the test "${gate.id}" a timeoutMs (the longest it may take, in milliseconds), so the task goes on when the test hangs.`);
    const missing = typeof gate?.command === 'string' && await missingProgram(gate.command);
    if (missing) advice.push(`The test "${gate!.id}" cannot start: there is no program "${missing}" on this computer that starts without a shell. ${TEST_COMMANDS}`);
  }
  return advice.length ? `${refused} ${advice.join(' ')}` : undefined;
}

/** What a member's call gives tests to, and what did not happen when one of them could never run. */
function givenTests(toolName: string, args: Record<string, unknown>): { given: Array<{ gates?: unknown } | null | undefined>; refused: string } {
  if (toolName === 'factory_change_task') return { given: [args], refused: 'The task was not changed.' };
  if (toolName === 'factory_plan_parts') return { given: Array.isArray(args.parts) ? args.parts : [], refused: 'The parts were not planned.' };
  const isCreate = toolName === 'factory_workflow' && args.action === 'create';
  return { given: toolName === 'factory_assign' ? [args] : isCreate ? [args.input as { gates?: unknown } | undefined] : [], refused: 'The task was not given out.' };
}

/** Tests run on handed-in files, so work with tests cannot be handed in as a Git commit. */
export async function unusableHandIn(handle: Pick<BesideMember, 'call'>, toolName: string, args: Record<string, unknown>): Promise<string | undefined> {
  if (toolName !== 'factory_workflow' || args.action !== 'submit') return undefined;
  const source = (args.input as { source?: { kind?: string } } | undefined)?.source;
  if (!source || source.kind === 'workspace') return undefined;
  const task = await handle.call('factory_workflow', { action: 'get', taskId: args.taskId }) as GatedTask;
  return task.gates?.length ? 'This task has tests, and FLUJO runs them on the files you hand in, not on a Git commit. Hand in with factory_submit_workspace instead.' : undefined;
}

/** Whether the chat's own agent can run commands unasked: then its team's tests give it nothing it does not have. */
async function runsCommands(chat: SharedState): Promise<boolean> {
  const flow = await agentOfChat(chat) ?? undefined;
  const configs = await mcpService.loadServerConfigs();
  if (!Array.isArray(configs)) return false;
  const commandTool: Record<string, string> = { bash: 'run', flujo: 'call_mcp_tool' };
  const step = findParentStep(flow, [chat.currentNodeId]);
  const rules = flow?.nodes?.find((node) => node.id === step?.nodeId)?.data.properties as { requireApprovalFor?: string[]; requireApprovalForWrites?: boolean } | undefined;
  if (rules?.requireApprovalForWrites) return false;
  return (step?.servers ?? []).some((server) => {
    const config = configs.find((candidate) => candidate.name === server.name);
    const tool = config?.transport === 'stdio' ? commandTool[shippedDescriptorForConfig(config)?.defaultName ?? ''] : undefined;
    return tool !== undefined && (!server.tools || server.tools.includes(tool)) && !rules?.requireApprovalFor?.includes(tool);
  });
}

/** What to ask before a test runs: the same as for any command of this chat, and every test of a chat that may not run commands itself. */
async function askedBefore(gate: Gate, chat: SharedState): Promise<AskedCall | undefined> {
  const about = commandLine(gate);
  if (gate.scope !== 'development') return { tool: RUN_TESTS, reason: 'publish', about };
  const command = [gate.command === '$node' ? 'node' : gate.command, ...gate.args].map((word) => `'${word.replaceAll("'", `'\\''`)}'`).join(' ');
  const level = approvalLevelNow(chat.approvalConversationId ?? chat.conversationId, approvalLevelOf(chat));
  const asks = await askedAboutAction(async () => ({ action: { kind: 'shell', tool: 'run', args: { command, shell: 'bash' } } }), level, chat);
  if (asks) return { tool: RUN_TESTS, reason: asks.reason, about: asks.about ?? about };
  return await runsCommands(chat) ? undefined : { tool: RUN_TESTS, reason: 'test', about };
}

export class TeamGates {
  private readonly ended = new AbortController();
  private readonly root: BesideMember;
  private due = false;
  private looking = false;
  /** The hand-ins whose tests are being worked on. Each has one test at a time, and none waits for another. */
  private readonly busy = new Map<string, TestWork>();
  /** The person's answers, by hand-in and test: a yes also covers a run that has to start again. Kept in the team's record. */
  private answers: NonNullable<UltrateamRecord['testAnswers']> | undefined;
  private asksAgain = false;
  private readonly lost = new Map<string, { times: number; notBefore: number; needsHelp: boolean }>();

  private readonly teamId: string;

  constructor(private readonly record: Pick<UltrateamRecord, 'teamId' | 'startedBy'>, private readonly team: BesideTeam, private readonly chatWasStopped: () => Promise<unknown>) {
    this.teamId = record.teamId;
    this.root = team.member('root', { allowedScopes: ['development', 'publication', 'release', 'live'] });
  }

  /** Runs what is waiting. Safe to call any number of times. */
  readonly look = bindToCurrentWorkspace((): void => {
    this.due = true;
    if (this.looking) return;
    this.looking = true;
    void continueWorkOf(this.record, () => this.startDue())
      .catch((error) => log.warn('Could not run a team\'s tests; the next sweep tries again', { teamId: this.teamId, error }));
  });

  /** The person set the team going again: tests they did not allow are asked about once more. */
  lookAgain(): void {
    this.asksAgain = true;
    this.look();
  }

  private async keepAnswers(): Promise<void> {
    await mutateUltrateam(this.teamId, (record) => ({ ...record, testAnswers: structuredClone(this.answers) }))
      .catch((error) => log.warn('Could not save what the person said to a team\'s tests; the next answer saves it too', { teamId: this.teamId, error }));
  }

  stop(): void {
    this.ended.abort();
  }

  /** What happens right now with the tests of a task that waits for them. */
  stateOf(task: GatedTask): NonNullable<UltrateamViewTask['tests']> {
    return this.busy.get(task.candidate!.id)?.state
      ?? (task.gates?.some((gate) => this.answers?.[runNames(task, gate)]?.answer === 'no') ? 'declined' : 'waiting');
  }

  /** Whether a test runs, or starts again by itself without anybody's help. */
  isAtWork(now = Date.now()): boolean {
    return [...this.busy.values()].some(({ state }) => state === 'running')
      || [...this.lost.values()].some(({ notBefore, needsHelp }) => !needsHelp && notBefore > now);
  }

  private async startDue(): Promise<void> {
    try {
      while (this.due && !this.ended.signal.aborted) {
        this.due = false;
        for (const next of await this.next()) void this.work(next);
      }
    } finally { this.looking = false; }
  }

  private async work(due: DueGate): Promise<void> {
    const { taskId, candidate } = due.task;
    const work: TestWork = { gate: due.gate, state: 'waiting', outdated: new AbortController() };
    this.busy.set(candidate!.id, work);
    tellChange('teams');
    try {
      await this.settle(due, work);
    } catch (error) {
      log.warn('Could not run a test of a team; the next sweep tries again', { teamId: this.teamId, taskId, gate: due.gate.id, error });
      return;
    } finally {
      this.busy.delete(candidate!.id);
      tellChange('teams');
    }
    this.look();
  }

  private async working(): Promise<{ conversationId: string; lead: string } | undefined> {
    const record = await loadUltrateam(this.teamId);
    if (record?.status !== 'working') return undefined;
    this.answers ??= structuredClone(record.testAnswers) ?? {};
    return { conversationId: record.conversationId, lead: record.members.find((member) => member.role === 'lead')!.name };
  }

  private async tasks(): Promise<GatedTask[]> {
    return (await this.root.call('factory_workflow', { action: 'list' }) as { tasks: GatedTask[] }).tasks;
  }

  /** The task as it is now, as long as the hand-in and the test still count. */
  private async current({ candidate }: GatedTask, gate: Gate): Promise<GatedTask | undefined> {
    return (await this.tasks()).find((task) => countsFor(task, candidate!.id, gate));
  }

  /** The next test of every task that waits for one and has none under way. What is under way for an outdated hand-in ends. */
  private async next(): Promise<DueGate[]> {
    const busy = new Map(this.busy);
    const team = await this.working();
    if (team && this.asksAgain) {
      this.asksAgain = false;
      for (const given of Object.values(this.answers ?? {})) if (given.answer !== 'yes') given.answer = undefined;
      await this.keepAnswers();
    }
    if (!team && busy.size === 0) return [];
    const tasks = await this.tasks();
    for (const [candidateId, { gate, outdated }] of busy) if (!tasks.some((task) => countsFor(task, candidateId, gate))) outdated.abort();
    if (!team) return [];
    const waiting = tasks.filter((task) => task.status === 'verification' && task.candidate && !busy.has(task.candidate.id)).flatMap((task) => (task.gates ?? []).map((gate) => ({
      task, gate, key: runNames(task, gate),
    }))).filter(({ task, gate, key }) => !task.verifications?.some((result) => result.gateDigest === contentDigest(gate)) && Date.now() >= (this.lost.get(key)?.notBefore ?? 0));
    if (waiting.length === 0) return [];
    if ((await this.root.call('factory_status') as { control?: { status?: string } }).control?.status === 'paused') return [];
    const chat = getConversationStates().get(team.conversationId) ?? await loadConversationState(team.conversationId);
    if (!chat) return [];
    const due = (await Promise.all(waiting.map(async (found) => ({ ...found, chat, asks: await askedBefore(found.gate, chat) }))))
      .filter(({ key, asks }) => !asks || (this.answers?.[key]?.answer ?? 'yes') === 'yes');
    return due.filter(({ task }, index) => due.findIndex((other) => other.task === task) === index);
  }

  private async settle(due: DueGate, work: TestWork): Promise<void> {
    const { task, gate, key } = due;
    const times = (this.lost.get(key)?.times ?? 0) + 1;
    if (task.candidate!.source && task.candidate!.source.kind !== 'workspace') {
      await this.tellBuilder(task, gate, await this.team.recordFailedTest({
        candidateId: task.candidate!.id, gate, runId: `${key}-0`, reason: 'FLUJO runs tests on handed-in files, and this hand-in is a Git commit. Hand in the files with factory_submit_workspace.',
      }));
      return;
    }
    const missing = await missingProgram(gate.command);
    if (missing) {
      await this.tryLater(due, times, true, `The test "${gate.id}" of ${task.taskId} cannot start: there is no program "${missing}" on this computer that starts without a shell. You can solve this yourself: give ${task.taskId} a test that starts here with factory_change_task {taskId:"${task.taskId}", gates, reason}, where gates are all tests it has from then on. What was handed in and its review stay, and FLUJO runs the new test at once. Or take the task back (takenBack: true) and give it out anew. ${TEST_COMMANDS} Only when the work cannot be checked without "${missing}", tell the person (recipient root) that "${missing}" has to be installed: FLUJO then runs the test by itself.`);
      return;
    }
    if (!await mayStartHostProgram()) {
      await this.tryLater(due, times, true, `The test "${gate.id}" of ${task.taskId} cannot run: ${NO_RIGHT} Go on without it: take the tests off with factory_change_task {taskId:"${task.taskId}", gates:[], reason}, and the review counts alone. Or tell the person (recipient root) that an admin can allow them to use this computer: FLUJO then runs the test by itself.`);
      return;
    }
    if (due.asks && !this.answers?.[key]?.answer && !await this.wasStarted(key)) {
      work.state = 'asking';
      tellChange('teams');
      await this.ask(due, work.outdated.signal);
      return;
    }
    work.state = 'running';
    tellChange('teams');
    let state: RunState | undefined;
    let problem: string | undefined;
    try {
      state = await this.run(task, gate, `${key}-${times}`, work.outdated.signal);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (this.ended.signal.aborted) return;
    if (state?.result) {
      this.lost.delete(key);
      if (state.result.outcome !== 'passed') await this.tellBuilder(task, gate, state.result);
      return;
    }
    if (!await this.current(task, gate)) return;
    log.warn('A team\'s test ended without a result; it is started again', { teamId: this.teamId, taskId: task.taskId, gate: gate.id, times, problem });
    await this.tryLater(due, times, false, `The test "${gate.id}" of ${task.taskId} ended ${times} times without a result${problem ? `: ${problem}` : '. The program that runs it stopped before it was done.'} FLUJO keeps starting it again by itself, and ${task.taskId} waits for it. You need not do anything; tell the person (recipient root) if the team cannot go on without it.`);
  }

  /** The test waits for its next try, longer each time. The lead hears of it once: at once when the test cannot go on without help. */
  private async tryLater({ task, key }: DueGate, times: number, needsHelp: boolean, text: string): Promise<void> {
    const team = await this.working();
    if (!team) return;
    const tellAt = needsHelp ? 1 : LOST_RUNS_BEFORE_NOTE;
    this.lost.set(key, { times, needsHelp, notBefore: times < tellAt ? 0 : Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (times - tellAt)) });
    if (times === tellAt) await this.tell(team.lead, task.taskId, text, `${key}-waits`);
  }

  /** After a restart a test may have been started already: the person allowed it then. */
  private async wasStarted(key: string): Promise<boolean> {
    return this.root.call('factory_verification', { action: 'reconcile', runId: `${key}-1` }).then(() => true, () => false);
  }

  private async ask({ task, gate, key, chat, asks }: DueGate, outdated: AbortSignal): Promise<void> {
    const conversationId = chat.approvalConversationId ?? chat.conversationId!;
    const signal = AbortSignal.any([this.ended.signal, outdated]);
    const approve = createLiveToolApproval({ conversationId, level: 'ask', onApprovalRequired: chat.onApprovalRequired });
    let answer: TestAnswer;
    const asked = this.answers?.[key]?.asked ?? 0;
    let said: string | undefined;
    try {
      const decision = await approve({ id: `${key}-${asked}`, name: RUN_TESTS, asks, args: { task: task.taskId, command: commandLine(gate), ...(gate.scope === 'development' ? {} : { scope: gate.scope }) }, background: { signal } });
      answer = decision.approved ? 'yes' : 'no';
      ({ said } = decision);
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof ToolApprovalUnavailableError)) throw error;
      answer = 'nobody to ask';
    }
    if (answer !== 'yes' && getConversationStates().get(chat.conversationId!)?.isCancelled) {
      await this.chatWasStopped();
      return;
    }
    this.answers = { ...this.answers, [key]: { answer, asked: asked + 1 } };
    await this.keepAnswers();
    if (answer === 'yes') return;
    const team = await this.working();
    if (team) await this.tell(team.lead, task.taskId, `${answer === 'no' ? `The person did not allow the test "${gate.id}" (${commandLine(gate)})` : `The test "${gate.id}" (${commandLine(gate)}) needs the person's OK, and nobody can be asked in this chat`}, so ${task.taskId} cannot be accepted yet. FLUJO asks again when the team is paused and resumed. ${said ? `The person said: ${said}` : 'Tell the person (recipient root) what the test is for.'}`);
  }

  /** Follows a test to its end. FACTORY ends it at its time limit, together with what it started. */
  private async run(task: GatedTask, gate: Gate, runId: string, outdated: AbortSignal): Promise<RunState> {
    const over = AbortSignal.any([this.ended.signal, outdated]);
    const verify = (args: Record<string, unknown>) => this.root.call('factory_verification', { ...args, runId }) as Promise<RunState>;
    let state = await verify({ action: 'start', candidateId: task.candidate!.id, gateId: gate.id });
    const runner = await this.runnerOf(runId);
    /** Of a run from before a restart only the process number is known, and another program may have that by now. */
    const believedUntil = runner || !gate.timeoutMs ? Infinity : Date.now() + gate.timeoutMs + RETRY_BASE_MS;
    let programs: WindowsProgram[] = [];
    let listAt = 0;
    let pause = LOOK_MS;
    try {
      while (state.status === 'running' && Date.now() < believedUntil && !over.aborted) {
        await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
        state = await verify({ action: 'reconcile' });
        if (!runner || programs.length > 0 || Date.now() < listAt) continue;
        programs = await programsOfRunner(runner).catch((error) => {
          if (pause === LOOK_MS) log.warn('Could not list the programs of a test; FLUJO tries again', { runId, error });
          pause *= 2;
          listAt = Date.now() + pause;
          return [];
        });
      }
      // The program may have written its result and ended between the two checks FACTORY makes.
      if (state.status === 'unknown') state = await verify({ action: 'reconcile' });
    } finally {
      if (runner && !this.ended.signal.aborted && state.status !== 'unknown') {
        await (state.status === 'running' ? endRunner(runner) : Promise.resolve()).then(() => endLeftPrograms(programs))
          .catch((error) => log.warn('Could not end the programs a test left behind', { runId, error }));
      }
    }
    return state;
  }

  /**
   * The process that runs a test, when this FLUJO started it. After a restart the number on the board may belong to
   * another program by now, so it is not given then. A look that fails does not end the test, which goes on all the same.
   */
  private async runnerOf(runId: string): Promise<number | undefined> {
    const run = await this.team.testRun(runId).catch((error) => {
      log.warn('Could not find out which program runs a test; FLUJO follows the test without it', { runId, error });
      return null;
    });
    return run?.pid && run.startedAt >= Date.now() - process.uptime() * 1_000 ? run.pid : undefined;
  }

  /** Whoever has the task by now hears of the failure, or the lead when nobody has it. */
  private async tellBuilder(task: GatedTask, gate: Gate, result: GateResult): Promise<void> {
    const now = await this.current(task, gate);
    if (!now) return;
    const output = await this.readOutput(result.diagnosticsRef).catch(() => '');
    const shown = output.length > OUTPUT_CHARACTERS ? `…${output.slice(-OUTPUT_CHARACTERS)}` : output;
    const recipient = now.assignee ?? (await loadUltrateam(this.teamId))?.members.find((member) => member.role === 'lead')?.name;
    if (recipient) await this.tell(recipient, task.taskId, [
      `The reviewer accepted ${task.taskId}, but its test "${gate.id}" ${result.outcome === 'timed_out' ? 'took too long and was stopped' : 'failed'}: ${commandLine(gate)}. ${result.reason ?? ''}`.trim(),
      ...(shown ? [`Its output:\n${shown}`, `The whole output: factory_artifact {action:"read", ref:"${result.diagnosticsRef}"} (base64).`] : []),
      'Fix it and hand in again. The test sees only the files you hand in. When the test itself is wrong or cannot start on this computer, tell the lead, who can give the task another one.',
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

  /** With a `messageId`, the same news after a restart of FLUJO is not told again. */
  private async tell(recipient: string, taskId: string, text: string, messageId?: string): Promise<void> {
    await this.root.call('factory_message', { recipient, taskId, kind: 'progress', text, ...(messageId ? { messageId } : {}) })
      .catch((error) => log.warn('Could not tell a team member about its tests', { teamId: this.teamId, recipient, taskId, error }));
  }
}
