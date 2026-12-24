import { randomUUID } from 'node:crypto';
import { createLogger } from '@/utils/logger';
import type { ModelReasoningEffort } from '@/shared/types/model/provider';
import type { UltrateamMachineChoice, UltrateamStartResponse } from '@/shared/types/ultrateam';
import { linkedMachineCaller, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { getLink, listLinks } from '@/backend/services/fleet/links';
import { isQuickChatEnabled } from '@/backend/services/workspace/modelAccess';
import { getMeeting } from '@/backend/services/meetings/store';
import { MeetingActionError, meetingWorkCaller } from '@/backend/execution/meeting/meetingAccess';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { checkUltrateamMember, checkUltrateamProposal, INSTRUCTIONS_LIMIT, ULTRATEAM_EFFORTS, type UltrateamProposal } from './teamSpec';
import { attachTeamToMeeting } from './meetingSink';
import { enableUltrateamChat, loadUltrateamSettings, withOutsideFolder, withOutsideFolders } from './teamSettings';
import { createTeamChat, resolveTeamModel } from './teamChat';
import { UltrateamActionError } from './teamErrors';
import {
  ensureUltrateamRunning, giveSeatFreshAgent, occupantTurnsOf, releaseMember, startUltrateam, stopMemberLoop, stopOutsideWorker, stopUltrateam, withUltrateamBoard,
} from './teamRunner';
import { listChatUltrateams, loadUltrateam, mutateUltrateam, type UltrateamMemberRecord, type UltrateamRecord } from './teamStore';

/**
 * Changing a team while it works (#1870, #1880, #1889): add a builder, give a
 * member another AI, effort, machine or instructions, give a member's seat a
 * fresh agent, let a member leave, message the lead, and start a team without a
 * chat command. Used by the team API and the chat's team tools.
 */

const log = createLogger('backend/services/ultrateam/teamMembers');
const TITLE_LIMIT = 120;
const MESSAGE_LIMIT = 20_000;
const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const CLOSED_TASK = new Set(['accepted', 'delivered', 'cancelled']);

async function liveRecord(teamId: string): Promise<UltrateamRecord> {
  const record = await loadUltrateam(teamId);
  if (!record) throw new UltrateamActionError('There is no such team.', 404);
  if (!['working', 'paused'].includes(record.status)) throw new UltrateamActionError('The team is not at work anymore, so it cannot change.', 409);
  return record;
}

function memberOf(record: UltrateamRecord, name: unknown): UltrateamMemberRecord {
  const member = typeof name === 'string' ? record.members.find((candidate) => candidate.name === name) : undefined;
  if (!member) throw new UltrateamActionError(`The team has no member ${String(name ?? '')}.`, 404);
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
    throw new UltrateamActionError(`The linked machine ${caller} asked for this change, and it can place members only on the team's machine or on itself, not on ${machineId}. The person on the team's machine can place members on its other machines.`, 403);
  }
  if (!await isLinkedMachine(machineId)) {
    throw new UltrateamActionError(`The machine ${machineId} is not linked to this FLUJO. Link it on the Fleet page first, or leave the member on this machine.`, 409);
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

function stringChange(value: unknown, field: string, limit: number): Change<string> {
  if (value === undefined) return { set: false };
  if (value === null || value === '') return { set: true, value: undefined };
  if (typeof value !== 'string' || value.trim().length > limit) throw new UltrateamActionError(`${field} is a text of at most ${limit} characters, or null to clear it.`);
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
    if (machine.value && member.outside) throw new UltrateamActionError(`${member.name} is an outside worker on this computer; it cannot move to another machine.`);
    if (machine.value && member.apps?.length) throw new UltrateamActionError(`${member.name} uses apps of this computer, which another machine does not have. Replace it with a member without apps first.`);
    if (machine.value) await checkMemberMachine(machine.value);
    changes.machineId = machine.value;
  }
  if (options.instructions) {
    const instructions = stringChange(input.instructions, 'instructions', INSTRUCTIONS_LIMIT);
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
  const record = await liveRecord(teamId);
  const settings = await loadUltrateamSettings();
  const checked = checkUltrateamMember(withOutsideFolder(input, settings.outsideFolder), {
    taken: new Set(record.members.map((member) => member.name.toLowerCase())), outsideAllowed: settings.outsideAllowed,
  });
  if (!checked.ok) throw new UltrateamActionError(checked.error);
  const member = checked.member;
  if (member.role !== 'builder') throw new UltrateamActionError('Only builders can join a team at work: it keeps its one lead and its one reviewer. Replace the lead or the reviewer instead.');
  if (member.machineId) await checkMemberMachine(member.machineId);
  const lead = record.members.find((candidate) => candidate.role === 'lead')!;
  try {
    await onOpenBoard(teamId, async (team) => team.addMember({ id: member.name, role: 'developer', parentId: lead.name, purpose: member.instructions ?? record.goal }));
  } catch (error) {
    throw new UltrateamActionError(`The team's board would not take ${member.name}: ${error instanceof Error ? error.message : String(error)}`, 409);
  }
  const updated = await mutateUltrateam(teamId, (current) => current.members.some((candidate) => candidate.name === member.name) ? undefined : {
    ...current, members: [...current.members, { ...member, childConversationId: randomUUID(), turns: 0, occupantTurns: 0 }],
  });
  if (!updated) throw new UltrateamActionError('There is no such team.', 404);
  await tellLead(updated, `${member.name} joined the team as a builder${member.instructions ? ` (${member.instructions})` : ''}. Give it work with factory_assign (assignee "${member.name}").`);
  if (updated.status === 'working') await ensureUltrateamRunning(updated);
  return updated;
}

/** Changes a member's AI, effort, machine or instructions; each applies from its next turn. */
export async function setUltrateamMember(teamId: string, input: { name?: unknown } & SeatChanges): Promise<UltrateamRecord> {
  const record = await liveRecord(teamId);
  const member = memberOf(record, input.name);
  if (member.retired) throw new UltrateamActionError(`${member.name} left the team.`, 409);
  const changes = await memberChanges(member, input, { instructions: true });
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
  return updated ?? record;
}

/**
 * Gives a member's seat a fresh agent (#1880): a new conversation, optionally with another AI, effort or machine.
 * Everything the seat owns on the board stays with it, so its tasks go on. Lifts a stop and a failure.
 */
export async function replaceUltrateamMember(teamId: string, input: { name?: unknown } & SeatChanges): Promise<UltrateamRecord> {
  const record = await liveRecord(teamId);
  const member = memberOf(record, input.name);
  if (member.retired) throw new UltrateamActionError(`${member.name} left the team; add a new builder instead.`, 409);
  const changes = await memberChanges(member, { model: input.model, effort: input.effort, machineId: input.machineId }, { instructions: false });
  await stopMemberLoop(teamId, member.name);
  if (member.outside) await stopOutsideWorker(teamId, member.name);
  const updated = await giveSeatFreshAgent(teamId, member.name, 'replaced', { ...changes, autoReplaced: undefined, rests: undefined });
  if (!updated) throw new UltrateamActionError('There is no such team.', 404);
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
  const record = await liveRecord(teamId);
  const member = memberOf(record, name);
  if (member.retired) return record;
  if (member.role === 'lead') throw new UltrateamActionError(`${member.name} leads the team and stays. Replace it to give the seat a fresh agent.`, 409);
  if (member.role === 'reviewer') throw new UltrateamActionError(`${member.name} is the team's one reviewer and stays. Replace it to give the seat a fresh agent.`, 409);
  const onlyBuilder = (current: UltrateamRecord) => !current.members.some((candidate) => candidate.role === 'builder' && !candidate.retired && candidate.name !== member.name);
  if (onlyBuilder(record)) throw new UltrateamActionError(`${member.name} is the team's only builder. Add another builder first, or replace ${member.name}.`, 409);
  const marked = await mutateUltrateam(teamId, (current) => onlyBuilder(current) ? undefined : {
    ...current, members: current.members.map((candidate) => candidate.name === member.name ? { ...candidate, retired: true } : candidate),
  });
  if (!marked) throw new UltrateamActionError('There is no such team.', 404);
  if (!marked.members.find((candidate) => candidate.name === member.name)?.retired) {
    throw new UltrateamActionError(`${member.name} is the team's only builder. Add another builder first, or replace ${member.name}.`, 409);
  }
  const stays = async () => {
    const back = await mutateUltrateam(teamId, (current) => ({
      ...current, members: current.members.map((candidate) => candidate.name === member.name ? { ...candidate, retired: undefined } : candidate),
    }));
    if (back?.status === 'working') await ensureUltrateamRunning(back);
  };
  let listed: { tasks?: Array<{ taskId: string; assignee: string; status: string }> };
  try {
    listed = await withUltrateamBoard(teamId, (team) => team.supervisor().call('factory_workflow', { action: 'list' }));
  } catch (error) {
    await stays();
    throw new UltrateamActionError(`${member.name} stays on the team for now: its open work could not be checked (${error instanceof Error ? error.message : String(error)}). Try again in a moment.`, 409);
  }
  const open = (listed.tasks ?? []).filter((task) => task.assignee === member.name && !CLOSED_TASK.has(task.status)).map((task) => task.taskId);
  if (open.length) {
    await stays();
    throw new UltrateamActionError(`${member.name} still owns open work (${open.join(', ')}). Replace it instead, so a fresh agent finishes that work.`, 409);
  }
  await stopMemberLoop(teamId, member.name);
  if (member.outside) await stopOutsideWorker(teamId, member.name);
  releaseMember(teamId, member.name);
  await tellLead(marked, `${member.name} left the team. Do not give it new work; factory_status shows who is on the team now.`);
  return marked;
}

/** A message from the person to the team's lead. */
export async function messageUltrateamLead(teamId: string, text: unknown): Promise<unknown> {
  const record = await liveRecord(teamId);
  if (typeof text !== 'string' || !text.trim() || text.length > MESSAGE_LIMIT) throw new UltrateamActionError(`text is the message, at most ${MESSAGE_LIMIT} characters.`);
  const lead = record.members.find((member) => member.role === 'lead')!;
  try {
    return await onOpenBoard(teamId, (team) => team.supervisor().call('factory_message', { recipient: lead.name, text: text.trim() }));
  } catch (error) {
    throw new UltrateamActionError(`The message did not reach the lead: ${error instanceof Error ? error.message : String(error)}`, 409);
  }
}

async function checkedProposal(raw: Record<string, unknown>): Promise<UltrateamProposal> {
  const settings = await loadUltrateamSettings();
  const checked = checkUltrateamProposal(withOutsideFolders(raw, settings.outsideFolder), { outsideAllowed: settings.outsideAllowed });
  if (!checked.ok) throw new UltrateamActionError(`The team was not started:\n- ${checked.errors.join('\n- ')}`);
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
    const title = stringChange(raw.title, 'title', TITLE_LIMIT);
    const conversationId = `meeting-${meeting.id}`;
    const here = team.members.filter((member) => !member.outside && !member.machineId);
    const wanted = here.find((member) => member.role === 'lead')?.model ?? here.find((member) => member.model)?.model;
    const model = await resolveTeamModel(wanted);
    if (model) {
      await createTeamChat({
        conversationId, title: (title.set && title.value) || `Meeting team · ${meeting.title.slice(0, 72)}`, modelId: model.id, agentTools: true,
      });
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
  const title = stringChange(raw.title, 'title', TITLE_LIMIT);
  let conversationId: string;
  if (raw.conversationId !== undefined && raw.conversationId !== null) {
    if (typeof raw.conversationId !== 'string' || !CONVERSATION_ID.test(raw.conversationId)) throw new UltrateamActionError('conversationId is the id of a chat.');
    if (!await loadConversationState(raw.conversationId).catch(() => undefined)) throw new UltrateamActionError('There is no such chat.', 404);
    const working = (await listChatUltrateams(raw.conversationId)).find((team) => team.status === 'working' || team.status === 'paused');
    if (working) throw new UltrateamActionError(`This chat already has a team at work (${working.teamId}). Stop it first, or start the team in a new chat.`, 409);
    conversationId = raw.conversationId;
  } else {
    if (!await isQuickChatEnabled()) throw new UltrateamActionError('Quick Chat is switched off here, so the team cannot get a chat of its own. Give the conversationId of an existing chat.', 409);
    const lead = team.members.find((member) => member.role === 'lead')!;
    const wanted = lead.model ?? team.members.find((member) => member.model && !member.machineId)?.model;
    const model = await resolveTeamModel(wanted);
    if (!model) throw noTeamModel(wanted);
    conversationId = await createTeamChat({ title: (title.set && title.value) || `Team: ${team.goal.split('\n')[0].slice(0, 80)}`, modelId: model.id, agentTools: true });
  }
  const record = await startUltrateam(conversationId, team, title.set && title.value ? { title: title.value } : {});
  enableUltrateamChat(conversationId);
  return { teamId: record.teamId, conversationId };
}
