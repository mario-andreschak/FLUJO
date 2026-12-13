import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'path';
import { FactoryTeam, type BoardAction, type FactoryTeamMember, type TeamBatch, type TeamEvent, type WaitResult } from 'flujo-factory/team';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { startHelper } from '@/backend/execution/flow/helperAgents/startHelper';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { registerToolSet } from '@/backend/execution/flow/toolSets';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import { factoryAgentsFor, type UltrateamProposal, type UltrateamRole } from './teamSpec';
import { hostedCustomerOutsideWorkersRefusal } from '@/backend/services/security/hostedCustomer';
import { deliverTeamMessageToChat, flushTeamOutbox } from './chatDelivery';
import {
  ULTRATEAM_GOAL_TASK, createUltrateamRecord, listUltrateams, loadUltrateam, mutateUltrateam, ultrateamBoardPath, ultrateamDirectory,
  type UltrateamMemberRecord, type UltrateamRecord,
} from './teamStore';

/**
 * Runs Ultrateams (#1706 step 5) on FACTORY's in-process board. Each FLUJO
 * member is a helper (`startHelper`) whose child conversation stays the same
 * for every turn. Between turns a member waits without using any AI and is
 * woken by FACTORY's change feed when it has new work or mail. The team ends
 * when the reviewer accepted the lead's whole job; the lead's answer then goes
 * back into the chat. Outside members (Claude Code or Codex) are FACTORY's own
 * local workers on the same board.
 */

const log = createLogger('backend/services/ultrateam/teamRunner');

/** How long work a member left undone waits before it is offered again (then twice as long each time). */
const NUDGE_MS = 120_000;
/** A failed turn is tried again after this pause, doubling up to RETRY_MAX_MS; a later success resets it. */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
/** Events kept per team for its card; older ones are still on the board. */
const RECENT_EVENTS = 300;
const RESULT_CHARACTERS = 60_000;

interface LiveTeam {
  teamId: string;
  team: FactoryTeam;
  loops: Map<string, AbortController>;
  /** Each member loop's end, so a finished team lets running turns end before it lets go of the board. */
  ended: Map<string, Promise<void>>;
  /** Members whose turn is running right now. */
  busy: Set<string>;
  release: Array<() => void>;
  recent: TeamEvent[];
  resume: { promise: Promise<void>; open: () => void };
  finishing?: Promise<void>;
}

const host = globalThis as typeof globalThis & { __flujoUltrateams?: Map<string, LiveTeam> };
const liveTeams = (): Map<string, LiveTeam> => (host.__flujoUltrateams ??= new Map());
const liveKey = (teamId: string) => workspaceCacheKey('ultrateam', teamId);

export function ultrateamToolSetName(teamId: string, member: string): string {
  return `ultrateam.${teamId}.${member}`;
}

const ROLE_WORD: Record<UltrateamRole, string> = { lead: 'lead', builder: 'builder', reviewer: 'reviewer' };

export function memberLabel(member: Pick<UltrateamMemberRecord, 'name' | 'role'>): string {
  return `${member.name} · Ultrateam ${ROLE_WORD[member.role]}`;
}

function wakeReason(actions: BoardAction[]): string {
  return actions.map((item) => 'unread' in item
    ? `${item.unread} unread message${item.unread === 1 ? '' : 's'} (read them with factory_inbox)`
    : `${item.action} ${item.taskId}`).join(', ') || 'a look at the board';
}

function openGate(): LiveTeam['resume'] {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => { open = resolve; });
  return { promise, open };
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
    signal.addEventListener('abort', done, { once: true });
  });
}

/** The board tools of one member, offered as FLUJO tools under the member's own name. */
function memberToolSet(handle: FactoryTeamMember) {
  return {
    tools: (): ToolDefinition[] => handle.tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema as ToolDefinition['inputSchema'] })),
    execute: async (toolName: string, args: Record<string, unknown>) => {
      try {
        return { success: true, data: await handle.call(toolName, args ?? {}) };
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

function firstPrompt(record: UltrateamRecord, member: UltrateamMemberRecord, handle: FactoryTeamMember, actions: BoardAction[]): string {
  const role = member.role === 'lead'
    ? 'You lead this team. Claim the team\'s job, split it into one task per builder with factory_assign (parentTask set to the job), then end your turn. Once every piece is accepted you are woken with "integrate": put the pieces together and hand in the whole job with factory_submit_workspace. Your hand-in is what the person gets, so its summary and files are the final answer. Answer your team\'s questions with factory_message.'
    : undefined;
  return [
    handle.prompt({ ...(member.instructions ? { instructions: member.instructions } : {}), ...(role ? { rolePrompt: role } : {}) }),
    'You work in FLUJO and may have no folder of your own: hand in work with factory_submit_workspace and files (each with its path and content).',
    `The team's goal: ${record.goal}`,
    `The board has something for you now: ${wakeReason(actions)}.`,
  ].join('\n\n');
}

async function runMember(live: LiveTeam, name: string, signal: AbortSignal): Promise<void> {
  const handle = live.team.member(name);
  let failures = 0;
  // Work that is still waiting after a pause, a failed turn or a stopped chat is taken up again at once.
  let again: WaitResult | undefined;
  const stillWaiting = (): WaitResult | undefined => {
    const now = handle.pending();
    return now.actions.length && !now.done ? { ...now, reason: 'work' } : undefined;
  };
  const holdWhilePaused = async () => {
    await Promise.race([live.resume.promise, sleep(60_000, signal)]);
    again = stillWaiting();
  };
  while (!signal.aborted) {
    const wait = again ?? await handle.waitForWork({ signal, nudgeMs: NUDGE_MS });
    again = undefined;
    if (wait.reason === 'aborted' || signal.aborted) return;
    if (wait.reason === 'done') return;
    const record = await loadUltrateam(live.teamId);
    if (!record || ['finished', 'stopped', 'failed'].includes(record.status)) return;
    if (record.status === 'paused') { await holdWhilePaused(); continue; }
    const member = record.members.find((candidate) => candidate.name === name);
    if (!member || member.stopped || member.outside) return;
    const first = !member.turns;
    live.busy.add(name);
    const result = await startHelper({
      parentConversationId: record.conversationId,
      prompt: first ? firstPrompt(record, member, handle, wait.actions) : `You were woken up because the board has something for you now: ${wakeReason(wait.actions)}. Start with factory_workflow {action:"next"}.`,
      label: memberLabel(member),
      ...(member.model ? { model: member.model } : {}),
      ...(member.apps ? { apps: member.apps } : {}),
      toolSets: [ultrateamToolSetName(live.teamId, name)],
      deliverToParent: false,
      childConversationId: member.childConversationId,
      ...(first ? {} : { continueConversation: true }),
      signal,
    }).finally(() => live.busy.delete(name));
    await mutateUltrateam(live.teamId, (current) => ({
      ...current,
      members: current.members.map((candidate) => candidate.name !== name ? candidate : {
        ...candidate,
        turns: (candidate.turns ?? 0) + 1,
        usage: {
          inputTokens: (candidate.usage?.inputTokens ?? 0) + (result.usage?.inputTokens ?? 0),
          outputTokens: (candidate.usage?.outputTokens ?? 0) + (result.usage?.outputTokens ?? 0),
        },
        lastError: result.status === 'failed' ? result.error : undefined,
      }),
    }));
    live.team.notify();
    if (signal.aborted) return;
    if (result.status === 'cancelled') {
      // The chat was stopped: the team holds instead of spending more, until the person resumes it.
      await pauseUltrateam(live.teamId, 'chat-stopped');
      await holdWhilePaused();
      continue;
    }
    if (result.status === 'failed') {
      failures += 1;
      const pause = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (failures - 1));
      log.warn('An Ultrateam member\'s turn failed; it is tried again after a pause', { teamId: live.teamId, member: name, pauseMs: pause, error: result.error });
      await sleep(pause, signal);
      again = stillWaiting();
      continue;
    }
    failures = 0;
  }
}

function startLoop(live: LiveTeam, member: UltrateamMemberRecord): void {
  if (live.loops.has(member.name) || member.stopped || member.outside) return;
  const controller = new AbortController();
  live.loops.set(member.name, controller);
  const run = bindToCurrentWorkspace(() => runMember(live, member.name, controller.signal));
  const ended = run()
    .catch((error) => log.warn('An Ultrateam member stopped unexpectedly; the next sweep starts it again', { teamId: live.teamId, member: member.name, error }))
    .finally(() => { if (live.loops.get(member.name) === controller) { live.loops.delete(member.name); live.ended.delete(member.name); } });
  live.ended.set(member.name, ended);
}

async function readResult(team: FactoryTeam): Promise<string> {
  const root = team.supervisor();
  const task = await root.call('factory_workflow', { action: 'get', taskId: ULTRATEAM_GOAL_TASK });
  const candidate = task?.candidate;
  if (!candidate) return '';
  const parts = [String(candidate.summary ?? '').trim()];
  let used = parts[0].length;
  const listing = await root.call('factory_candidate_files', { candidateId: candidate.id }).catch(() => ({ files: [] }));
  for (const file of (listing.files ?? []) as Array<{ path: string; size: number }>) {
    if (used >= RESULT_CHARACTERS) { parts.push(`(${file.path} and more files are on the team's board.)`); break; }
    const read = await root.call('factory_candidate_files', { candidateId: candidate.id, path: file.path, length: Math.min(65_536, RESULT_CHARACTERS - used) }).catch(() => null);
    const text = typeof read?.text === 'string' ? read.text : '';
    parts.push(`--- ${file.path} ---\n${text}${file.size > text.length ? '\n(cut short; the whole file is on the team\'s board)' : ''}`);
    used += text.length;
  }
  return parts.filter(Boolean).join('\n\n');
}

async function finish(live: LiveTeam): Promise<void> {
  live.finishing ??= (async () => {
    const result = await readResult(live.team).catch((error) => { log.warn('Could not read the team\'s accepted work', { teamId: live.teamId, error }); return ''; });
    const record = await mutateUltrateam(live.teamId, (current) => current.status === 'finished' ? undefined
      : { ...current, status: 'finished', finishedAt: Date.now(), result });
    if (!record) return;
    const lead = record.members.find((member) => member.role === 'lead')!;
    await deliverTeamMessageToChat(record, {
      id: `ultrateam-result-${record.teamId}`,
      kind: 'completion',
      senderConversationId: lead.childConversationId,
      senderName: memberLabel(lead),
      content: `The team's job was reviewed and accepted. The lead's answer:\n\n${result || '(The lead handed in no text.)'}\n\nWrite the final answer for the person from this.`,
    });
    void letTeamEnd(live);
  })();
  await live.finishing;
}

/** Messages to root (the chat) go into the chat; everything is kept for the team card. */
function onBatch(live: LiveTeam, batch: TeamBatch): void {
  live.recent.push(...batch.events);
  if (live.recent.length > RECENT_EVENTS) live.recent.splice(0, live.recent.length - RECENT_EVENTS);
  for (const event of batch.events) {
    if (event.topic === 'review' && event.type === 'candidate_accepted' && event.taskId === ULTRATEAM_GOAL_TASK) void bindToCurrentWorkspace(() => finish(live))();
    if (event.topic === 'message' && event.type === 'message_sent' && event.to === 'root') void bindToCurrentWorkspace(() => forwardToChat(live, event))();
  }
}

async function forwardToChat(live: LiveTeam, event: Extract<TeamEvent, { type: 'message_sent' }>): Promise<void> {
  const record = await loadUltrateam(live.teamId);
  if (!record || record.status !== 'working') return;
  const sender = record.members.find((member) => member.name === event.from);
  await deliverTeamMessageToChat(record, {
    id: `ultrateam-message-${record.teamId}-${event.messageId}`,
    kind: 'message',
    senderConversationId: sender?.childConversationId ?? record.conversationId,
    senderName: sender ? memberLabel(sender) : event.from,
    content: `${event.kind ? `(${event.kind}) ` : ''}${event.text}\n\nAnswer with team_message (recipient ${event.from}${event.messageId ? `, replyTo ${event.messageId}` : ''}).`,
  });
  await live.team.supervisor().call('factory_inbox', { markRead: [event.messageId] }).catch(() => undefined);
}

/**
 * After the whole job is accepted every member is done: each loop ends once its running turn (if any) ends, and only
 * then the team lets go of its board and tools, so no turn is cut off.
 */
async function letTeamEnd(live: LiveTeam): Promise<void> {
  await Promise.allSettled([...live.ended.values()]);
  if (liveTeams().get(liveKey(live.teamId)) === live) stopLive(live);
}

function stopLive(live: LiveTeam): void {
  for (const controller of live.loops.values()) controller.abort();
  live.loops.clear();
  for (const release of live.release.splice(0)) { try { release(); } catch { /* best effort */ } }
  live.team.close();
  liveTeams().delete(liveKey(live.teamId));
}

/** Starts (or, after a restart, picks up) the runner of one saved team. Safe to call any number of times. */
export async function ensureUltrateamRunning(record: UltrateamRecord): Promise<void> {
  if (!['working', 'paused'].includes(record.status)) return;
  let live = liveTeams().get(liveKey(record.teamId));
  if (!live) {
    const team = new FactoryTeam(ultrateamBoardPath(record.teamId), { cwd: path.join(ultrateamDirectory(record.teamId), 'work') });
    live = { teamId: record.teamId, team, loops: new Map(), ended: new Map(), busy: new Set(), release: [], recent: [], resume: openGate() };
    liveTeams().set(liveKey(record.teamId), live);
    const current = live;
    // The card shows what happened before a restart too: the board keeps every event.
    try {
      const history = team.changes({ after: 0, signal: AbortSignal.timeout(1500) });
      const first = await history.next();
      await history.return(undefined);
      if (!first.done) current.recent.push(...first.value.events.slice(-RECENT_EVENTS));
    } catch { /* the card starts empty; new events still arrive */ }
    for (const member of record.members) {
      if (member.outside) continue;
      current.release.push(registerToolSet(ultrateamToolSetName(record.teamId, member.name), memberToolSet(team.member(member.name))));
    }
    current.release.push(team.subscribe(bindToCurrentWorkspace((batch: TeamBatch) => onBatch(current, batch))));
    // The job may have been accepted while FLUJO was not running.
    const goal = await team.supervisor().call('factory_workflow', { action: 'get', taskId: ULTRATEAM_GOAL_TASK }).catch(() => null);
    if (goal?.status === 'accepted') { await finish(current); return; }
  }
  if (record.status === 'working') {
    for (const member of record.members) startLoop(live, member);
    await startOutsideMembers(live, record);
  }
}

async function startOutsideMembers(live: LiveTeam, record: UltrateamRecord): Promise<void> {
  const root = live.team.supervisor();
  const running = new Set((((await root.call('factory_workers', { lines: 1 }).catch(() => ({ workers: [] }))).workers ?? []) as Array<{ agentId: string; state: string }>)
    .filter((worker) => ['starting', 'running', 'waiting'].includes(worker.state)).map((worker) => worker.agentId));
  for (const member of record.members) {
    if (!member.outside || member.stopped || running.has(member.name)) continue;
    try {
      const refusal = hostedCustomerOutsideWorkersRefusal();
      if (refusal) throw new Error(refusal);
      await mkdir(member.outside.folder, { recursive: true });
      await root.call('factory_start_worker', {
        agentId: member.name, provider: member.outside.program, cwd: member.outside.folder,
        ...(member.instructions ? { instructions: member.instructions } : {}),
        ...(member.model ? { model: member.model } : {}),
      });
    } catch (error) {
      await mutateUltrateam(record.teamId, (current) => ({ ...current, members: current.members.map((candidate) => candidate.name === member.name ? { ...candidate, lastError: error instanceof Error ? error.message : String(error) } : candidate) }));
    }
  }
}

/** Creates the team's board, gives the lead the whole job and starts every member. */
export async function startUltrateam(conversationId: string, team: UltrateamProposal): Promise<UltrateamRecord> {
  const teamId = `team-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  await mkdir(ultrateamDirectory(teamId), { recursive: true });
  const board = new FactoryTeam(ultrateamBoardPath(teamId), { cwd: path.join(ultrateamDirectory(teamId), 'work') });
  try {
    board.create({ mission: team.goal, agents: factoryAgentsFor(team) });
    const lead = team.members.find((member) => member.role === 'lead')!;
    await board.supervisor().call('factory_assign', {
      taskId: ULTRATEAM_GOAL_TASK,
      assignee: lead.name,
      problem: team.goal,
      acceptance: team.checklist?.length ? `Every part is done: ${team.checklist.join('; ')}.` : `The goal is met in full: ${team.goal}`,
      verificationPolicy: { mode: 'review-only', reason: 'The team\'s reviewer judges the work against the goal.' },
      ...(team.checklist?.length ? { checklist: team.checklist } : {}),
    });
  } finally { board.close(); }
  const now = Date.now();
  const record: UltrateamRecord = {
    teamId, conversationId, goal: team.goal, ...(team.checklist ? { checklist: team.checklist } : {}), status: 'working',
    members: team.members.map((member) => ({ ...member, childConversationId: randomUUID(), turns: 0 })),
    createdAt: now, updatedAt: now,
  };
  await createUltrateamRecord(record);
  await ensureUltrateamRunning(record);
  return record;
}

export async function pauseUltrateam(teamId: string, by: 'person' | 'chat-stopped' = 'person'): Promise<UltrateamRecord | null> {
  const record = await mutateUltrateam(teamId, (current) => current.status === 'working' ? { ...current, status: 'paused', pausedBy: by } : undefined);
  const live = liveTeams().get(liveKey(teamId));
  if (live && record?.status === 'paused') await live.team.supervisor().call('factory_pause').catch(() => undefined);
  return record;
}

export async function resumeUltrateam(teamId: string): Promise<UltrateamRecord | null> {
  const record = await mutateUltrateam(teamId, (current) => current.status === 'paused' ? { ...current, status: 'working', pausedBy: undefined } : undefined);
  if (!record) return null;
  // Stop in the chat leaves its idle state marked stopped until its next run; the person resuming the team lifts
  // that mark, or every member would be stopped again at once.
  const chat = getConversationStates().get(record.conversationId);
  if (chat?.isCancelled && !['running', 'awaiting_tool_approval', 'paused_debug'].includes(chat.status ?? '')) chat.isCancelled = false;
  await ensureUltrateamRunning(record);
  const live = liveTeams().get(liveKey(teamId));
  if (live) {
    await live.team.supervisor().call('factory_resume').catch(() => undefined);
    const gate = live.resume;
    live.resume = openGate();
    gate.open();
  }
  return record;
}

export async function stopUltrateamMember(teamId: string, name: string): Promise<UltrateamRecord | null> {
  const record = await mutateUltrateam(teamId, (current) => ({ ...current, members: current.members.map((member) => member.name === name ? { ...member, stopped: true } : member) }));
  const live = liveTeams().get(liveKey(teamId));
  live?.loops.get(name)?.abort();
  const member = record?.members.find((candidate) => candidate.name === name);
  if (live && member?.outside) await live.team.supervisor().call('factory_stop_worker', { agentId: name }).catch(() => undefined);
  return record;
}

export async function stopUltrateam(teamId: string): Promise<UltrateamRecord | null> {
  const live = liveTeams().get(liveKey(teamId));
  const record = await mutateUltrateam(teamId, (current) => ['finished', 'stopped'].includes(current.status) ? undefined : { ...current, status: 'stopped', finishedAt: Date.now() });
  if (live) {
    for (const member of record?.members ?? []) if (member.outside) await live.team.supervisor().call('factory_stop_worker', { agentId: member.name }).catch(() => undefined);
    stopLive(live);
  }
  return record;
}

/** The latest board events, for the team card and the Waves view: kept while the team runs, read from its board after. */
export async function recentUltrateamEvents(teamId: string): Promise<TeamEvent[]> {
  const live = liveTeams().get(liveKey(teamId));
  if (live) return [...live.recent];
  return withUltrateamBoard(teamId, async (team) => {
    const events: TeamEvent[] = [];
    const history = team.changes({ after: 0, signal: AbortSignal.timeout(2000) });
    try {
      for await (const batch of history) {
        events.push(...batch.events);
        if (!batch.more) break;
      }
    } finally { await history.return(undefined); }
    return events.slice(-RECENT_EVENTS);
  });
}

/** Members whose turn is running right now. */
export function busyUltrateamMembers(teamId: string): Set<string> {
  return new Set(liveTeams().get(liveKey(teamId))?.busy ?? []);
}

/** Runs `read` on a team's board: the live one, or one opened just for this and closed after. */
export async function withUltrateamBoard<T>(teamId: string, read: (team: FactoryTeam) => Promise<T>): Promise<T> {
  const live = liveTeams().get(liveKey(teamId));
  if (live) return read(live.team);
  const team = new FactoryTeam(ultrateamBoardPath(teamId), { cwd: path.join(ultrateamDirectory(teamId), 'work') });
  try { return await read(team); } finally { team.close(); }
}

export function isUltrateamLive(teamId: string): boolean {
  return liveTeams().has(liveKey(teamId));
}

/** Picks up every working or paused team of the current workspace (after a restart, or a runner that ended). */
export async function sweepUltrateams(): Promise<void> {
  for (const record of await listUltrateams()) {
    try {
      if (record.outbox?.length) await flushTeamOutbox(record);
      if (['working', 'paused'].includes(record.status)) await ensureUltrateamRunning(record);
    } catch (error) { log.warn('Could not pick up an Ultrateam; the next sweep tries again', { teamId: record.teamId, error }); }
  }
}
