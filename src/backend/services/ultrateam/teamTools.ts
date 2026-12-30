import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { addStepToolSetResolver, registerToolSet, type ToolSetOutcome } from '@/backend/execution/flow/toolSets';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import { PlacesInChats } from '@/backend/execution/flow/grownChat';
import { createLogger } from '@/utils/logger';
import { tellChange } from '@/utils/workspaceChanges';
import { checkUltrateamProposal, ULTRATEAM_EFFORTS } from './teamSpec';
import { attachTeamToMeeting } from './meetingSink';
import { hasUltrateamEnded, listChatUltrateams, type UltrateamRecord } from './teamStore';
import { letTeamWorkForWhoeverAsks, recentUltrateamEvents, resumeUltrateam, startUltrateam, stopUltrateam, stopUltrateamMember, withUltrateamBoard } from './teamRunner';
import { changeUltrateamTask } from './taskChanges';
import { addUltrateamMember, checkMemberMachine, replaceUltrateamMember, retireUltrateamMember, setUltrateamMember } from './teamMembers';
import { enableUltrateamChat, isUltrateamChat, teamRules, withOutsideFolders } from './teamSettings';
import { latestTeamMessages, viewUltrateam } from './teamView';

/**
 * The chat's own team tools (#1706 step 5): the agent in a chat proposes a team
 * with `team_start`, watches it, messages it, changes its members and stops it.
 * They are offered in a chat where the person typed `/ultrateam`, in a chat that
 * has a team, and in any step whose Ultracode setting is "always" (then the AI
 * may choose a team itself).
 */

const log = createLogger('backend/services/ultrateam/teamTools');

export const ULTRATEAM_TOOL_SET = 'ultrateam';

const host = globalThis as typeof globalThis & { __flujoUltrateamToolsRegistered?: boolean };

/** A message the person typed that starts with "/ultrateam" (never one an agent or automation injected). */
export function askedForTeam(message: { role?: string; content?: unknown; injected?: boolean; agentMessage?: unknown }): boolean {
  if (message.role !== 'user' || message.injected || message.agentMessage) return false;
  const text = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : '')).join('') : '';
  return /^\s*\/ultrateam\b/i.test(text);
}

const chatsThatAskedForTeam = new PlacesInChats((message) => askedForTeam(message) ? [message.id] : []);

/** After a restart: a chat that has a team keeps its team tools (a typed `/ultrateam` is in its messages anyway). */
export function loadUltrateamChats(records: Iterable<Pick<UltrateamRecord, 'conversationId'>>): void {
  for (const record of records) enableUltrateamChat(record.conversationId);
}

const memberSchema = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'One word, unique in the team, for example "writer-1".' },
    role: { type: 'string', enum: ['lead', 'builder', 'reviewer'], description: 'lead: splits the job and puts the result together (exactly one). builder: does one piece. reviewer: checks every piece and the whole (exactly one).' },
    model: { type: 'string', description: 'Optional AI for this member (name or id); default: yours.' },
    effort: { type: 'string', enum: ULTRATEAM_EFFORTS, description: 'Optional reasoning effort for this member\'s AI, if the AI offers it; default: the AI\'s own setting.' },
    machineId: { type: 'string', description: 'Optional connected machine (its id from the page Machines) that runs this member with its own AIs; default: this computer. Its model must be one of that machine\'s AIs.' },
    apps: { type: 'array', description: 'Optional apps for this member, only from your own apps; default: all of yours.', items: { type: 'object', properties: { server: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } } }, required: ['server'] } },
    instructions: { type: 'string', description: 'What this member should focus on.' },
    outside: { type: 'object', description: 'Only when the person allowed outside workers: run this builder or reviewer as Claude Code or Codex in a folder, with full access to the computer.', properties: { program: { type: 'string', enum: ['claude', 'codex'] }, folder: { type: 'string' } }, required: ['program', 'folder'] },
  },
  required: ['name', 'role'],
};

const teamIdSchema = { type: 'string', description: 'The team you mean, as its messages name it. Needed when several teams are at work in this chat; default: the one at work, else the latest.' };

export function buildUltrateamTools(): ToolDefinition[] {
  return [
    {
      name: 'team_start',
      description: 'When the person typed /ultrateam, or a job is big enough for several agents: start an Ultrateam: one lead who splits it into pieces and puts the result together, builders who each do a piece, and one reviewer who checks every piece and the whole. Work counts only once the reviewer accepts it. Members work on their own and message each other; their questions to you arrive in this chat. The lead\'s accepted answer comes back here when the whole job is done; then write the final answer. Keep the team small: 2 to 5 builders.',
      inputSchema: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'The whole job, with everything the team needs to know.' },
          members: { type: 'array', items: memberSchema, description: 'The team: one lead, at least one builder, one reviewer.' },
          checklist: { type: 'array', items: { type: 'string' }, description: 'Optional parts of what counts as done; the lead ticks them off.' },
        },
        required: ['goal', 'members'],
      },
    },
    {
      name: 'team_status',
      description: 'See your team now: each member (working, waiting or done), the board\'s tasks by column, checklists and the latest messages.',
      inputSchema: { type: 'object', properties: { teamId: teamIdSchema } },
    },
    {
      name: 'team_message',
      description: 'Message one member of your team, or "team" for everyone (write @name to point at someone). Use it to answer a member\'s question (replyTo) or to steer the team.',
      inputSchema: {
        type: 'object',
        properties: {
          recipient: { type: 'string', description: 'A member\'s name or "team".' },
          text: { type: 'string' },
          kind: { type: 'string', enum: ['question', 'answer', 'progress', 'blocker', 'handoff'] },
          replyTo: { type: 'string', description: 'The messageId you answer.' },
          teamId: teamIdSchema,
        },
        required: ['recipient', 'text'],
      },
    },
    {
      name: 'team_member',
      description: 'Change your team while it works. add: a new builder joins (give the lead a note on what it should do). set: another AI (model), effort, machine or instructions for a member, from its next turn. replace: the member\'s seat gets a fresh agent (a new conversation, optionally with another model, effort or machine) that goes on with everything the seat owns; use it when a member failed or got stuck. retire: a builder leaves; only when it owns no open task (otherwise replace it). An empty text clears model, effort, machineId or instructions.',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['add', 'set', 'replace', 'retire'] },
          name: { type: 'string', description: 'The member\'s name (for add: the new builder\'s name, one word).' },
          model: { type: 'string', description: 'An AI (name or id).' },
          effort: { type: 'string', description: `One of ${ULTRATEAM_EFFORTS.join(', ')}, if the member's AI offers it.` },
          machineId: { type: 'string', description: 'A connected machine\'s id; "" for this computer.' },
          instructions: { type: 'string', description: 'For add and set: what the member should focus on.' },
          teamId: teamIdSchema,
        },
        required: ['action', 'name'],
      },
    },
    {
      name: 'team_task',
      description: 'Change a task your team already has, also while it is worked on. text and acceptance: what should be done and what counts as done, each in full. name: the member who has it from now on. takenBack: true when it is no longer to be done, false to bring it back. Whoever works on it stops and goes on with what the board says now; what was there before stays on the board. When the task is done already, a new text makes a new task from it. team_status shows the tasks.',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'The task as team_status names it; "goal" is the whole job (only its text can change).' },
          text: { type: 'string', description: 'What should be done, in full.' },
          acceptance: { type: 'string', description: 'What counts as done, in full.' },
          name: { type: 'string', description: 'The member who gets it; "" for nobody.' },
          takenBack: { type: 'boolean' },
          teamId: teamIdSchema,
        },
        required: ['taskId'],
      },
    },
    {
      name: 'team_stop',
      description: 'Stop one member (member) or the whole team. A stopped team keeps its board, and team_go_on lets it go on.',
      inputSchema: { type: 'object', properties: { member: { type: 'string' }, teamId: teamIdSchema } },
    },
    {
      name: 'team_go_on',
      description: 'Let a paused or stopped team go on where it was, when the person asks for it.',
      inputSchema: { type: 'object', properties: { teamId: teamIdSchema } },
    },
  ];
}

async function sentMessage(team: UltrateamRecord, messageId: unknown): Promise<boolean> {
  const events = await recentUltrateamEvents(team.teamId).catch(() => []);
  return events.some((event) => event.topic === 'message' && event.type === 'message_sent' && (event.messageId === messageId || event.groupId === messageId));
}

/** The team a call is about: the one it names, else the only one at work that its message or member belongs to. */
async function chatTeam(name: string, args: Record<string, unknown>, conversationId: string): Promise<UltrateamRecord | { error: string }> {
  const teams = await listChatUltrateams(conversationId);
  if (!teams.length) return { error: 'This chat has no team yet. Start one with team_start.' };
  if (args.teamId) return teams.find((team) => team.teamId === args.teamId) ?? { error: `This chat has no team ${String(args.teamId)}.` };
  const atWork = teams.filter((team) => !hasUltrateamEnded(team));
  if (atWork.length < 2) return atWork[0] ?? teams.at(-1)!;

  if (args.replyTo) {
    const askedBy = await Promise.all(atWork.map((team) => sentMessage(team, args.replyTo)));
    const asking = atWork.filter((_, index) => askedBy[index]);
    if (asking.length === 1) return asking[0];
  }
  const member = name === 'team_message' ? args.recipient : name === 'team_stop' ? args.member : args.action === 'add' ? undefined : args.name;
  const withMember = atWork.filter((team) => team.members.some((candidate) => candidate.name === member));
  if (withMember.length === 1) return withMember[0];
  const list = atWork.map((team) => `- ${team.teamId}: ${team.goal.slice(0, 200)} (members: ${team.members.map((candidate) => candidate.name).join(', ')})`);
  return { error: `Several teams are at work in this chat. Call ${name} again with the teamId of the one you mean:\n${list.join('\n')}` };
}

export async function executeUltrateamTool(name: string, args: Record<string, unknown>, conversationId: string): Promise<ToolSetOutcome> {
  if (name === 'team_start') {
    const { outsideFolder, ...rules } = await teamRules();
    const checked = checkUltrateamProposal(withOutsideFolders(args, outsideFolder), rules);
    if (!checked.ok) return { success: false, error: `The team was not started:\n- ${checked.errors.join('\n- ')}` };
    try {
      for (const member of checked.team.members) if (member.machineId) await checkMemberMachine(member.machineId);
    } catch (error) {
      return { success: false, error: `The team was not started: ${error instanceof Error ? error.message : String(error)}` };
    }
    const liveMeetingParticipant = FlowExecutor.conversationStates.get(conversationId)?.meetingParticipant;
    const sink = liveMeetingParticipant
      ? ({
          kind: 'meeting',
          meetingId: liveMeetingParticipant.meetingId,
          requestedByParticipantId: liveMeetingParticipant.participantId,
        } as const)
      : undefined;
    const record = await (sink ? startUltrateam(conversationId, checked.team, { sink }) : startUltrateam(conversationId, checked.team));
    if (sink) await attachTeamToMeeting(record, sink);
    enableUltrateamChat(conversationId);
    return { success: true, data: { teamId: record.teamId, members: record.members.map((member) => ({ name: member.name, role: member.role })),
      note: sink
        ? 'The team is at work. Its members\' questions reach you at your next turn in this meeting (answer with team_message), and everyone in the meeting gets the lead\'s accepted answer. You can end your turn now.'
        : 'The team is at work. Its members wait without using the AI when they have nothing to do. Members\' questions arrive in this chat; the lead\'s accepted answer comes back here when the reviewer accepted the whole job. You can end your turn now.' } };
  }
  const team = await chatTeam(name, args, conversationId);
  if ('error' in team) return { success: false, error: team.error };
  if (name === 'team_status') return { success: true, data: { ...await viewUltrateam(team), messages: await latestTeamMessages(team.teamId) } };
  if (name === 'team_message') {
    try {
      await letTeamWorkForWhoeverAsks(team);
      const sent = await withUltrateamBoard(team.teamId, (board) => board.supervisor().call('factory_message', {
        recipient: args.recipient, text: args.text, ...(args.kind ? { kind: args.kind } : {}), ...(args.replyTo ? { replyTo: args.replyTo } : {}),
      }));
      tellChange('teams');
      return { success: true, data: sent };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (name === 'team_member') {
    try {
      const updated = args.action === 'add' ? await addUltrateamMember(team.teamId, { name: args.name, role: 'builder', model: args.model || undefined, effort: args.effort || undefined, machineId: args.machineId || undefined, instructions: args.instructions || undefined })
        : args.action === 'set' ? await setUltrateamMember(team.teamId, args)
          : args.action === 'replace' ? await replaceUltrateamMember(team.teamId, args)
            : args.action === 'retire' ? await retireUltrateamMember(team.teamId, args.name)
              : null;
      if (!updated) return { success: false, error: 'action is add, set, replace or retire.' };
      const member = updated.members.find((candidate) => candidate.name === args.name);
      return { success: true, data: { teamId: updated.teamId, member: member && { name: member.name, role: member.role, model: member.model, effort: member.effort, machineId: member.machineId, retired: member.retired === true } } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (name === 'team_task') {
    try {
      const task = await changeUltrateamTask(team.teamId, { ...args, name: args.name === '' ? null : args.name }, 'chat');
      return { success: true, data: { teamId: team.teamId, task } };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  if (name === 'team_stop') {
    if (typeof args.member === 'string' && args.member) {
      if (!team.members.some((member) => member.name === args.member)) return { success: false, error: `The team has no member ${args.member}.` };
      await stopUltrateamMember(team.teamId, args.member);
      return { success: true, data: { stopped: args.member } };
    }
    await stopUltrateam(team.teamId);
    return { success: true, data: { stopped: team.teamId } };
  }
  if (name === 'team_go_on') {
    const now = await resumeUltrateam(team.teamId);
    if (now?.status !== 'working') return { success: false, error: 'This team has finished its job. Start a new one with team_start.' };
    return { success: true, data: { goesOn: team.teamId } };
  }
  return { success: false, error: `Unknown team tool ${name}.` };
}

/** Registers the chat's team tools and the rule that offers them (once per process). */
export function registerUltrateamTools(): void {
  if (host.__flujoUltrateamToolsRegistered) return;
  host.__flujoUltrateamToolsRegistered = true;
  registerToolSet(ULTRATEAM_TOOL_SET, {
    tools: () => buildUltrateamTools(),
    execute: (toolName, args, context) => executeUltrateamTool(toolName, args, context.conversationId),
  });
  addStepToolSetResolver(({ state, ultracode }) => {
    if (ultracode === 'always') return [ULTRATEAM_TOOL_SET];
    if (state.conversationId && isUltrateamChat(state.conversationId)) return [ULTRATEAM_TOOL_SET];
    return chatsThatAskedForTeam.of(state.messages ?? []).size > 0 ? [ULTRATEAM_TOOL_SET] : undefined;
  });
}
