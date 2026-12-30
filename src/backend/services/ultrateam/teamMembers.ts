import { randomUUID } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import type { ModelReasoningEffort } from '@/shared/types/model/provider';
import type { UltrateamMachineChoice, UltrateamStartResponse } from '@/shared/types/ultrateam';
import { linkedMachineCaller, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { getLink, listLinks } from '@/backend/services/fleet/links';
import { copyFolderOfChat, placeInFolder, setFolderOfChat } from '@/backend/services/projects/chatFolder';
import type { ChatProjectBinding } from '@/backend/services/projects/chatProjectBindings';
import { WorkspaceMutationError } from '@/utils/workspace';
import { tellChange } from '@/utils/workspaceChanges';
import { isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import { getMeeting } from '@/backend/services/meetings/store';
import { levelOfMeeting } from '@/backend/execution/meeting/levelOfMeeting';
import { MeetingActionError, meetingWorkCaller } from '@/backend/execution/meeting/meetingAccess';
import { chatAbove } from '@/backend/execution/meeting/participantTargets';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { checkUltrateamMember, checkUltrateamProposal, ULTRATEAM_EFFORTS, type UltrateamProposal } from './teamSpec';
import { attachTeamToMeeting } from './meetingSink';
import { enableUltrateamChat, teamRules, withOutsideFolder, withOutsideFolders } from './teamSettings';
import { createTeamChat, resolveTeamModel } from './teamChat';
import { boardRefused, UltrateamActionError } from './teamErrors';
import {
  ensureUltrateamRunning, giveSeatFreshAgent, letTeamWorkForWhoeverAsks, occupantTurnsOf, releaseMember, startUltrateam, stopMemberLoop, stopOutsideWorker, stopUltrateam, wakeUltrateamMembers, withUltrateamBoard,
} from './teamRunner';
import { loadUltrateam, mutateUltrateam, ULTRATEAM_GOAL_TASK, type UltrateamMemberRecord, type UltrateamRecord } from './teamStore';

/**
 * Changing a team while it works (#1870, #1880, #1889): add a builder, give a
 * member another AI, effort, machine or instructions, give a member's seat a
 * fresh agent, let a member leave, add a task, message the lead, and start a team without a
 * chat command. Used by the team API and the chat's team tools.
 */

const log = createLogger('backend/services/ultrateam/teamMembers');
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The team's job takes further parts until the lead hands it in. */
const OPEN_FOR_PARTS = new Set(['ready', 'running', 'revision_required']);
const CLOSED_TASK = new Set(['accepted', 'delivered', 'cancelled']);

/** The team somebody changes, which works for that person from then on. `check` first refuses what cannot be done, and then nothing changes. */
export async function teamToChange<T>(teamId: string, check: (record: UltrateamRecord) => T | Promise<T>): Promise<T & { record: UltrateamRecord }> {
  const record = await loadUltrateam(teamId);
  if (!record) throw new UltrateamActionError('There is no such team.', 404, 'team-gone');
  if (!['working', 'paused'].includes(record.status)) throw new UltrateamActionError('The team is not at work anymore, so it cannot change.', 409, 'team-over');
  const checked = await check(record);
  return { ...checked, record: await letTeamWorkForWhoeverAsks(record) };
}

function memberOf(record: UltrateamRecord, name: unknown): UltrateamMemberRecord {
  const member = typeof name === 'string' ? record.members.find((candidate) => candidate.name === name) : undefined;
  if (!member) throw new UltrateamActionError(`The team has no member ${String(name ?? '')}.`, 404, 'team-member-gone', { member: String(name ?? '') });
  return member;
}

/** The member a person gives a task to. */
export function memberWhoTakesWork(record: UltrateamRecord, name: unknown): UltrateamMemberRecord {
  const member = memberOf(record, name);
  if (member.role === 'reviewer') throw new UltrateamActionError(`${member.name} does not build. Give the task to a builder.`, 409, 'team-member-not-builder', { member: member.name });
  if (member.retired) throw new UltrateamActionError(`${member.name} left the team.`, 409, 'team-member-gone', { member: member.name });
  if (member.stopped) throw new UltrateamActionError(`${member.name} was stopped and takes no new work. Replace it first, or give the task to another builder.`, 409, 'team-member-stopped', { member: member.name });
  return member;
}

async function isLinkedMachine(machineId: string): Promise<boolean> {
  const link = await getLink(machineId).catch(() => null);
  return Boolean(link && !link.revokedAt);
}

/**
 * A member can run on this machine or on a machine linked to it. A change a linked machine asks for may place members
 * only here or on that machine itself: this machine's other links are for the person here (#1894).
 */
export async function checkMemberMachine(machineId: string): Promise<void> {
  const caller = linkedMachineCaller();
  if (caller && machineId !== caller) {
    throw new UltrateamActionError(`The connected machine ${caller} asked for this change, and it can place members only on the team's machine or on itself, not on ${machineId}. The person on the team's machine can place members on its other machines.`, 403, 'only-from-its-machine', { machine: caller });
  }
  if (!await isLinkedMachine(machineId)) {
    throw new UltrateamActionError(`The machine ${machineId} is not connected to this FLUJO. Connect it on the page Machines first, or leave the member on this machine.`, 409, 'team-machine-not-linked');
  }
}

/** The machines a member of a team here can be placed on besides this one, as this machine names them. */
export async function memberMachineChoices(): Promise<UltrateamMachineChoice[]> {
  const caller = linkedMachineCaller();
  return (await listLinks())
    .filter((link) => !caller || link.machineId === caller)
    .map((link) => ({ machineId: link.machineId, name: link.card.name }));
}

/** A field a change leaves out keeps its value; null or "" clears it. */
type Change<T> = { set: false } | { set: true; value: T | undefined };

function stringChange(value: unknown, field: string, limit = Infinity): Change<string> {
  if (value === undefined) return { set: false };
  if (value === null || value === '') return { set: true, value: undefined };
  if (typeof value !== 'string' || value.trim().length > limit) throw new UltrateamActionError(`${field} is a text${Number.isFinite(limit) ? ` of at most ${limit} characters` : ''}, or null to clear it.`);
  return { set: true, value: value.trim() || undefined };
}

function effortChange(value: unknown): Change<ModelReasoningEffort> {
  const change = stringChange(value, 'effort', 20);
  if (change.set && change.value && !ULTRATEAM_EFFORTS.includes(change.value.toLowerCase() as ModelReasoningEffort)) {
    throw new UltrateamActionError(`effort is one of ${ULTRATEAM_EFFORTS.join(', ')}, or null for the AI's own setting.`);
  }
  return change.set ? { set: true, value: change.value?.toLowerCase() as ModelReasoningEffort | undefined } : change;
}

interface SeatChanges { model?: unknown; effort?: unknown; machineId?: unknown; instructions?: unknown }

/** The checked changes to a member, as record fields (undefined clears a field). */
async function memberChanges(member: UltrateamMemberRecord, input: SeatChanges, options: { instructions: boolean }): Promise<Partial<UltrateamMemberRecord>> {
  const changes: Partial<UltrateamMemberRecord> = {};
  const model = stringChange(input.model, 'model', 200);
  if (model.set) changes.model = model.value;
  const effort = effortChange(input.effort);
  if (effort.set) changes.effort = effort.value;
  const machine = stringChange(input.machineId, 'machineId', 64);
  if (machine.set) {
    if (machine.value && member.outside) throw new UltrateamActionError(`${member.name} is an outside worker on this computer; it cannot move to another machine.`, 400, 'team-member-stays-here', { member: member.name });
    if (machine.value && member.apps?.length) throw new UltrateamActionError(`${member.name} uses apps of this computer, which another machine does not have. Replace it with a member without apps first.`, 400, 'team-member-stays-here', { member: member.name });
    if (machine.value) await checkMemberMachine(machine.value);
    changes.machineId = machine.value;
  }
  if (options.instructions) {
    const instructions = stringChange(input.instructions, 'instructions');
    if (instructions.set) changes.instructions = instructions.value;
  }
  return changes;
}

type Board = Parameters<Parameters<typeof withUltrateamBoard>[1]>[0];

/** A paused team's board takes no changes; a change the person makes meanwhile opens it for that change only. */
async function onOpenBoard<T>(teamId: string, change: (team: Board) => Promise<T>): Promise<T> {
  return withUltrateamBoard(teamId, async (team) => {
    if ((await loadUltrateam(teamId))?.status !== 'paused') return change(team);
    await team.supervisor().call('factory_resume');
    try {
      return await change(team);
    } finally {
      // The person may have resumed the team meanwhile; then its board stays open.
      if ((await loadUltrateam(teamId))?.status === 'paused') {
        await team.supervisor().call('factory_pause').catch((error) => log.warn('Could not pause the team\'s board again after a change', { teamId, error }));
      }
    }
  });
}

async function tellLead(record: UltrateamRecord, text: string): Promise<void> {
  const lead = record.members.find((member) => member.role === 'lead');
  if (!lead) return;
  await onOpenBoard(record.teamId, (team) => team.supervisor().call('factory_message', { recipient: lead.name, text, kind: 'progress' }))
    .catch((error) => log.warn('Could not tell the lead about a change to its team', { teamId: record.teamId, error }));
}

/** Adds a builder to a team at work: its seat on the board, its tools, its loop; the lead hears of it. */
export async function addUltrateamMember(teamId: string, input: unknown): Promise<UltrateamRecord> {
  const { record, member } = await teamToChange(teamId, async ({ members }) => {
    const { outsideFolder, ...rules } = await teamRules();
    const checked = checkUltrateamMember(withOutsideFolder(input, outsideFolder), {
      ...rules, taken: new Set(members.map((member) => member.name.toLowerCase())),
    });
    if (!checked.ok) throw new UltrateamActionError(checked.error);
    const { member } = checked;
    if (member.role !== 'builder') throw new UltrateamActionError('Only builders can join a team at work: it keeps its one lead and its one reviewer. Replace the lead or the reviewer instead.', 400, 'team-only-builders-join');
    if (member.machineId) await checkMemberMachine(member.machineId);
    return { member };
  });
  const lead = record.members.find((candidate) => candidate.role === 'lead')!;
  try {
    await onOpenBoard(teamId, async (team) => team.addMember({ id: member.name, role: 'developer', parentId: lead.name, purpose: member.instructions ?? record.goal }));
  } catch (error) {
    throw boardRefused(`The team's board would not take ${member.name}`, error);
  }
  const updated = await mutateUltrateam(teamId, (current) => current.members.some((candidate) => candidate.name === member.name) ? undefined : {
    ...current, members: [...current.members, { ...member, childConversationId: randomUUID(), turns: 0, occupantTurns: 0 }],
  });
  if (!updated) throw new UltrateamActionError('There is no such team.', 404, 'team-gone');
  await tellLead(updated, `${member.name} joined the team as a builder${member.instructions ? ` (${member.instructions})` : ''}. Give it work with factory_assign (assignee "${member.name}").`);
  if (updated.status === 'working') await ensureUltrateamRunning(updated);
  return updated;
}

/** Changes a member's AI, effort, machine or instructions; each applies from its next turn. */
export async function setUltrateamMember(teamId: string, input: { name?: unknown } & SeatChanges): Promise<UltrateamRecord> {
  const { record, member, changes } = await teamToChange(teamId, async (team) => {
    const member = memberOf(team, input.name);
    if (member.retired) throw new UltrateamActionError(`${member.name} left the team.`, 409, 'team-member-gone', { member: member.name });
    return { member, changes: await memberChanges(member, input, { instructions: true }) };
  });
  const updated = await mutateUltrateam(teamId, (current) => ({
    ...current,
    members: current.members.map((candidate) => {
      if (candidate.name !== member.name) return candidate;
      // A conversation from before seats did not note its AI and machine: note them now, so the change shows.
      const started = occupantTurnsOf(candidate) > 0;
      return {
        ...candidate,
        ...(started && candidate.conversationModel === undefined ? { conversationModel: candidate.model ?? '' } : {}),
        ...(started && candidate.conversationMachineId === undefined ? { conversationMachineId: candidate.machineId ?? '' } : {}),
        ...(started && candidate.instructionsSeen === undefined ? { instructionsSeen: candidate.instructions ?? '' } : {}),
        ...changes,
      };
    }),
  }));
  if ('machineId' in changes && updated?.status === 'working') wakeUltrateamMembers(teamId);
  return updated ?? record;
}

/**
 * Gives a member's seat a fresh agent (#1880): a new conversation, optionally with another AI, effort or machine.
 * Everything the seat owns on the board stays with it, so its tasks go on. Lifts a stop and a failure.
 */
export async function replaceUltrateamMember(teamId: string, input: { name?: unknown } & SeatChanges): Promise<UltrateamRecord> {
  const { member, changes } = await teamToChange(teamId, async (team) => {
    const member = memberOf(team, input.name);
    if (member.retired) throw new UltrateamActionError(`${member.name} left the team; add a new builder instead.`, 409, 'team-member-gone', { member: member.name });
    return { member, changes: await memberChanges(member, { model: input.model, effort: input.effort, machineId: input.machineId }, { instructions: false }) };
  });
  await stopMemberLoop(teamId, member.name);
  if (member.outside) await stopOutsideWorker(teamId, member.name);
  const updated = await giveSeatFreshAgent(teamId, member.name, 'replaced', { ...changes, autoReplaced: undefined, rests: undefined });
  if (!updated) throw new UltrateamActionError('There is no such team.', 404, 'team-gone');
  if (updated.status === 'working') await ensureUltrateamRunning(updated);
  return updated;
}

/**
 * Lets a builder leave the team, only when it owns no open work (otherwise replace it, so the work goes on). The member
 * is marked as leaving first, so no task can be given to it between the check and the change (the board refuses
 * `factory_assign` to a member who left); when it still owns open work, or its work cannot be checked, the mark is
 * taken back.
 */
export async function retireUltrateamMember(teamId: string, name: unknown): Promise<UltrateamRecord> {
  const onlyBuilder = (current: UltrateamRecord, leaves: string) => !current.members.some((candidate) => candidate.role === 'builder' && !candidate.retired && candidate.name !== leaves);
  const { record, member } = await teamToChange(teamId, (team) => {
    const member = memberOf(team, name);
    if (member.retired) return { member };
    if (member.role === 'lead') throw new UltrateamActionError(`${member.name} leads the team and stays. Replace it to give the seat a fresh agent.`, 409, 'team-one-lead-one-reviewer', { member: member.name });
    if (member.role === 'reviewer') throw new UltrateamActionError(`${member.name} is the team's one reviewer and stays. Replace it to give the seat a fresh agent.`, 409, 'team-one-lead-one-reviewer', { member: member.name });
    if (onlyBuilder(team, member.name)) throw new UltrateamActionError(`${member.name} is the team's only builder. Add another builder first, or replace ${member.name}.`, 409, 'team-last-builder', { member: member.name });
    return { member };
  });
  if (member.retired) return record;
  const marked = await mutateUltrateam(teamId, (current) => onlyBuilder(current, member.name) ? undefined : {
    ...current, members: current.members.map((candidate) => candidate.name === member.name ? { ...candidate, retired: true } : candidate),
  });
  if (!marked) throw new UltrateamActionError('There is no such team.', 404, 'team-gone');
  if (!marked.members.find((candidate) => candidate.name === member.name)?.retired) {
    throw new UltrateamActionError(`${member.name} is the team's only builder. Add another builder first, or replace ${member.name}.`, 409, 'team-last-builder', { member: member.name });
  }
  const stays = async () => {
    const back = await mutateUltrateam(teamId, (current) => ({
      ...current, members: current.members.map((candidate) => candidate.name === member.name ? { ...candidate, retired: undefined } : candidate),
    }));
    if (back?.status === 'working') await ensureUltrateamRunning(back);
  };
  let listed: { tasks?: Array<{ taskId: string; assignee: string | null; status: string }> };
  try {
    listed = await withUltrateamBoard(teamId, (team) => team.supervisor().call('factory_workflow', { action: 'list' }));
  } catch (error) {
    await stays();
    throw boardRefused(`${member.name} stays on the team for now, because its open work could not be checked`, error);
  }
  const open = (listed.tasks ?? []).filter((task) => task.assignee === member.name && !CLOSED_TASK.has(task.status)).map((task) => task.taskId);
  if (open.length) {
    await stays();
    throw new UltrateamActionError(`${member.name} still owns open work (${open.join(', ')}). Give those tasks to another member first, or replace ${member.name}, so a fresh agent finishes them.`, 409, 'team-member-has-work', { member: member.name, tasks: open });
  }
  await stopMemberLoop(teamId, member.name);
  if (member.outside) await stopOutsideWorker(teamId, member.name);
  releaseMember(teamId, member.name);
  await tellLead(marked, `${member.name} left the team. Do not give it new work; factory_status shows who is on the team now.`);
  return marked;
}

function textOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new UltrateamActionError(`text is ${what}.`, 400, 'team-says-something');
  return value.trim();
}

/** A short name for a task out of its own words, as the lead gives them ("fix-the-login-page"). */
function taskIdFor(text: string, taken: ReadonlySet<string>): string {
  const words = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 5).join('-').slice(0, 40).replace(/-$/, '') || 'task';
  let id = words;
  for (let next = 2; taken.has(id); next += 1) id = `${words}-${next}`;
  return id;
}

const TASK_OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function taskOperationId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !TASK_OPERATION_ID.test(value)) {
    throw new UltrateamActionError('operationId is not a UUID.', 400);
  }
  return value.toLowerCase();
}

function builderOf(record: UltrateamRecord, name: unknown): UltrateamMemberRecord {
  const member = memberWhoTakesWork(record, name);
  if (member.role !== 'builder') throw new UltrateamActionError(`${member.name} does not build. Give the task to a builder.`, 409, 'team-member-not-builder', { member: member.name });
  return member;
}

/** Gives a builder a task of the person's own, as a further part of the team's job; the lead hears of it (#1918). */
export async function addUltrateamTask(teamId: string, input: { name?: unknown; text?: unknown; operationId?: unknown }): Promise<void> {
  const operationId = taskOperationId(input.operationId);
  const { record, earlier, problem } = await teamToChange(teamId, (team) => {
    const earlier = operationId ? team.taskAddOperations?.[operationId] : undefined;
    if (!earlier) builderOf(team, input.name);
    return { earlier, problem: earlier?.problem ?? textOf(input.text, 'what should be done') };
  });
  const assigned = await onOpenBoard(teamId, async (team) => {
    const board = team.supervisor();
    const { tasks = [] }: { tasks?: Array<{ taskId: string; status: string }> } = await board.call('factory_workflow', { action: 'list' });
    if (earlier && tasks.some(({ taskId }) => taskId === earlier.taskId)) return undefined;
    if (!OPEN_FOR_PARTS.has(tasks.find(({ taskId }) => taskId === ULTRATEAM_GOAL_TASK)?.status ?? '')) {
      throw new UltrateamActionError('The lead already handed in the whole job, so no part can be added now. Tell the lead what is missing.', 409, 'team-job-handed-in');
    }
    const member = builderOf(record, earlier?.name ?? input.name);
    let operation = earlier ?? { taskId: taskIdFor(problem, new Set(tasks.map((task) => task.taskId))), name: member.name, problem };
    if (operationId && !earlier) {
      const reserved = await mutateUltrateam(teamId, (current) => {
        if (current.taskAddOperations?.[operationId]) return undefined;
        const taken = new Set([
          ...tasks.map((task) => task.taskId),
          ...Object.values(current.taskAddOperations ?? {}).map(({ taskId }) => taskId),
        ]);
        operation = { taskId: taskIdFor(problem, taken), name: member.name, problem };
        return { ...current, taskAddOperations: { ...current.taskAddOperations, [operationId]: operation } };
      });
      operation = reserved?.taskAddOperations?.[operationId] ?? operation;
      if (tasks.some(({ taskId }) => taskId === operation.taskId)) return undefined;
    }
    try {
      await board.call('factory_assign', {
        taskId: operation.taskId, assignee: operation.name, problem: operation.problem, acceptance: operation.problem, parentTask: ULTRATEAM_GOAL_TASK,
        verificationPolicy: { mode: 'review-only', reason: 'The person added this task; the team\'s reviewer judges the work against it.' },
      });
    } catch (error) {
      throw boardRefused('The task could not be added', error);
    }
    return operation;
  });
  if (assigned) {
    tellChange('teams');
    await tellLead(record, `The person added a task for ${assigned.name}: ${assigned.problem}\nIt is on the board as a part of the team's job. Put its result together with the other parts.`);
  }
}

/** A message from the person to the team's lead, about one task when `taskId` is given. */
export async function messageUltrateamLead(teamId: string, text: unknown, taskId?: unknown): Promise<unknown> {
  const { record, message, about } = await teamToChange(teamId, () => ({ message: textOf(text, 'the message'), about: stringChange(taskId, 'taskId', 128) }));
  const lead = record.members.find((member) => member.role === 'lead')!;
  try {
    const sent = await onOpenBoard(teamId, (team) => team.supervisor().call('factory_message', {
      recipient: lead.name, text: message, ...(about.set && about.value ? { taskId: about.value } : {}),
    }));
    tellChange('teams');
    return sent;
  } catch (error) {
    throw boardRefused('The message did not reach the lead', error);
  }
}

async function checkedProposal(raw: Record<string, unknown>): Promise<UltrateamProposal> {
  const { outsideFolder, ...rules } = await teamRules();
  const checked = checkUltrateamProposal(withOutsideFolders(raw, outsideFolder), rules);
  if (!checked.ok) throw new UltrateamActionError(`The team was not started:\n- ${checked.errors.join('\n- ')}`, 400, 'team-not-started', undefined, checked.errors.join('\n'));
  for (const member of checked.team.members) if (member.machineId) await checkMemberMachine(member.machineId);
  return checked.team;
}

/**
 * Starts a team for a meeting, as the work of whoever started that meeting. Its members' conversations hang under one
 * chat per meeting, which needs an AI of its own only when a member runs here.
 */
async function startMeetingTeam(raw: Record<string, unknown>, motionId: string | undefined): Promise<UltrateamStartResponse> {
  if (typeof raw.meetingId !== 'string' || !CONVERSATION_ID.test(raw.meetingId)) {
    throw new UltrateamActionError('meetingId must be a valid meeting id.');
  }
  const meeting = await getMeeting(raw.meetingId);
  if (!meeting) throw new UltrateamActionError('There is no such meeting.', 404);
  let peer: string | undefined;
  try { peer = meetingWorkCaller(meeting); }
  catch (error) { throw error instanceof MeetingActionError ? new UltrateamActionError(error.message, error.status) : error; }
  return runForLinkedMachine(peer, async () => {
    const team = await checkedProposal(raw);
    const title = stringChange(raw.title, 'title');
    const folder = await folderForTeam(raw.folder);
    const conversationId = `meeting-${meeting.id}`;
    const here = team.members.filter((member) => !member.outside && !member.machineId);
    const wanted = here.find((member) => member.role === 'lead')?.model ?? here.find((member) => member.model)?.model;
    const model = await resolveTeamModel(wanted);
    const above = chatAbove(meeting);
    if (model) {
      await createTeamChat({
        conversationId,
        title: (title.set && title.value) || `Meeting team · ${meeting.title.slice(0, 72)}`,
        modelId: model.id,
        agentTools: true,
        parentConversationId: above,
        requireApproval: await levelOfMeeting(meeting),
      });
      await copyFolderOfChat(above, conversationId, folder);
    } else if (here.length > 0) {
      throw noTeamModel(wanted);
    }
    const sink = { kind: 'meeting', meetingId: meeting.id, ...(motionId ? { motionId } : {}) } as const;
    const record = await startUltrateam(conversationId, team, {
      ...(title.set && title.value ? { title: title.value } : {}), sink, ...(motionId ? {} : { meetingBefore: meeting }),
    });
    if (!await attachTeamToMeeting(record, sink)) {
      await stopUltrateam(record.teamId);
      throw new UltrateamActionError('There is no such meeting.', 404);
    }
    return { teamId: record.teamId, conversationId, meetingId: meeting.id };
  });
}

/** `null` is no folder, and nothing when none was said. */
async function folderForTeam(folder: unknown): Promise<ChatProjectBinding | null | undefined> {
  const change = stringChange(folder, 'folder');
  if (!change.set) return undefined;
  if (!change.value) return null;
  return placeInFolder(change.value).catch((error: unknown) => {
    throw error instanceof WorkspaceMutationError ? new UltrateamActionError(error.message, 409) : error;
  });
}

function noTeamModel(wanted: string | undefined): UltrateamActionError {
  return new UltrateamActionError(wanted ? `There is no AI called "${wanted}" here.` : 'This FLUJO has no AI that can use tools yet. Add one on the Models page first.', 409);
}

/**
 * Starts a team without a chat command (POST /api/ultrateam): in a given chat, or in a new chat of its own with the
 * lead's AI (or the first AI here that can use tools).
 */
export async function startUltrateamTeam(input: unknown, options: { motionId?: string } = {}): Promise<UltrateamStartResponse> {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  if (raw.meetingId !== undefined && raw.meetingId !== null) return startMeetingTeam(raw, options.motionId);
  const team = await checkedProposal(raw);
  const title = stringChange(raw.title, 'title');
  let conversationId: string;
  if (raw.conversationId !== undefined && raw.conversationId !== null) {
    if (typeof raw.conversationId !== 'string' || !CONVERSATION_ID.test(raw.conversationId)) throw new UltrateamActionError('conversationId is the id of a chat.');
    if (!await loadConversationState(raw.conversationId).catch(() => undefined)) throw new UltrateamActionError('There is no such chat.', 404);
    conversationId = raw.conversationId;
  } else {
    if (!await isQuickChatEnabled()) throw new UltrateamActionError('AIs without an agent are switched off here, so the team cannot get a chat of its own. Give the conversationId of an existing chat.', 409);
    const lead = team.members.find((member) => member.role === 'lead')!;
    const wanted = lead.model ?? team.members.find((member) => member.model && !member.machineId)?.model;
    const model = await resolveTeamModel(wanted);
    if (!model) throw noTeamModel(wanted);
    const folder = await folderForTeam(raw.folder);
    conversationId = await createTeamChat({ title: (title.set && title.value) || `Team: ${team.goal.split('\n')[0].slice(0, 80)}`, modelId: model.id, agentTools: true });
    await setFolderOfChat(conversationId, folder ?? null);
  }
  const record = await startUltrateam(conversationId, team, title.set && title.value ? { title: title.value } : {});
  enableUltrateamChat(conversationId);
  return { teamId: record.teamId, conversationId };
}
