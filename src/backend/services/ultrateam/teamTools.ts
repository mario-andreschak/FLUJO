import { loadCollectionItem, saveCollectionItem } from '@/utils/storage/backend';
import { retryTransientFileOperation } from '@/utils/transientFileRetry';
import { workspaceCacheKey } from '@/utils/workspace';
import { addStepToolSetResolver, registerToolSet, type ToolSetOutcome } from '@/backend/execution/flow/toolSets';
import type { ToolDefinition } from '@/backend/execution/flow/types';
import type { UltrateamSettings } from '@/shared/types/ultrateam';
import { checkUltrateamProposal } from './teamSpec';
import { isHostedCustomer } from '@/backend/services/security/hostedCustomer';
import { listChatUltrateams, type UltrateamRecord } from './teamStore';
import { startUltrateam, stopUltrateam, stopUltrateamMember, withUltrateamBoard } from './teamRunner';
import { viewUltrateam } from './teamView';

/**
 * The chat's own team tools (#1706 step 5): the agent in a chat proposes a team
 * with `team_start`, watches it, messages it and stops it. They are offered in
 * a chat where the person typed `/ultrateam`, in a chat that has a team, and in
 * any step whose Ultracode setting is "always" (then the AI may choose a team
 * itself).
 */

export const ULTRATEAM_TOOL_SET = 'ultrateam';
const SETTINGS = 'ultrateam-settings';

const host = globalThis as typeof globalThis & { __flujoUltrateamChats?: Set<string>; __flujoUltrateamToolsRegistered?: boolean };
const enabledChats = (): Set<string> => (host.__flujoUltrateamChats ??= new Set());

/** A message the person typed that starts with "/ultrateam" (never one an agent or automation injected). */
export function askedForTeam(message: { role?: string; content?: unknown; injected?: boolean; agentMessage?: unknown }): boolean {
  if (message.role !== 'user' || message.injected || message.agentMessage) return false;
  const text = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.map((part) => (part && typeof part === 'object' && 'text' in part ? String((part as { text?: unknown }).text ?? '') : '')).join('') : '';
  return /^\s*\/ultrateam\b/i.test(text);
}

export async function loadUltrateamSettings(): Promise<UltrateamSettings> {
  const saved = await retryTransientFileOperation(() => loadCollectionItem<Partial<UltrateamSettings> | null>(SETTINGS, 'settings', null), { label: 'ultrateam-settings-read' });
  return { outsideAllowed: saved?.outsideAllowed === true && !isHostedCustomer(), ...(typeof saved?.outsideFolder === 'string' && saved.outsideFolder.trim() ? { outsideFolder: saved.outsideFolder.trim() } : {}) };
}

export async function saveUltrateamSettings(settings: UltrateamSettings): Promise<UltrateamSettings> {
  const clean: UltrateamSettings = { outsideAllowed: settings.outsideAllowed === true, ...(settings.outsideFolder?.trim() ? { outsideFolder: settings.outsideFolder.trim() } : {}) };
  await retryTransientFileOperation(() => saveCollectionItem(SETTINGS, 'settings', clean), { label: 'ultrateam-settings-save' });
  return clean;
}

/** After a restart: a chat that has a team keeps its team tools (a typed `/ultrateam` is in its messages anyway). */
export function loadUltrateamChats(records: UltrateamRecord[]): void {
  for (const record of records) enabledChats().add(workspaceCacheKey(record.conversationId));
}

/** An outside member the proposal gave no folder works in the folder from the settings. */
function withOutsideFolders(args: Record<string, unknown>, folder: string | undefined): Record<string, unknown> {
  if (!folder || !Array.isArray(args.members)) return args;
  return { ...args, members: args.members.map((member) => {
    const outside = member && typeof member === 'object' ? (member as { outside?: unknown }).outside : undefined;
    return outside && typeof outside === 'object' && !(outside as { folder?: unknown }).folder ? { ...member, outside: { ...outside, folder } } : member;
  }) };
}

const memberSchema = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'One word, unique in the team, for example "writer-1".' },
    role: { type: 'string', enum: ['lead', 'builder', 'reviewer'], description: 'lead: splits the job and puts the result together (exactly one). builder: does one piece. reviewer: checks every piece and the whole (exactly one).' },
    model: { type: 'string', description: 'Optional AI for this member (name or id); default: yours.' },
    apps: { type: 'array', description: 'Optional apps for this member, only from your own apps; default: all of yours.', items: { type: 'object', properties: { server: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } } }, required: ['server'] } },
    instructions: { type: 'string', description: 'What this member should focus on.' },
    outside: { type: 'object', description: 'Only when the person allowed outside workers: run this builder or reviewer as Claude Code or Codex in a folder, with full access to the computer.', properties: { program: { type: 'string', enum: ['claude', 'codex'] }, folder: { type: 'string' } }, required: ['program', 'folder'] },
  },
  required: ['name', 'role'],
};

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
      inputSchema: { type: 'object', properties: { teamId: { type: 'string', description: 'Optional; default: this chat\'s latest team.' } } },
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
          teamId: { type: 'string' },
        },
        required: ['recipient', 'text'],
      },
    },
    {
      name: 'team_stop',
      description: 'Stop one member (member) or the whole team. A stopped team keeps its board.',
      inputSchema: { type: 'object', properties: { member: { type: 'string' }, teamId: { type: 'string' } } },
    },
  ];
}

async function chatTeam(conversationId: string, teamId: unknown): Promise<UltrateamRecord | { error: string }> {
  const teams = await listChatUltrateams(conversationId);
  const team = typeof teamId === 'string' && teamId ? teams.find((candidate) => candidate.teamId === teamId) : teams.at(-1);
  return team ?? { error: teams.length ? `This chat has no team ${String(teamId)}.` : 'This chat has no team yet. Start one with team_start.' };
}

export async function executeUltrateamTool(name: string, args: Record<string, unknown>, conversationId: string): Promise<ToolSetOutcome> {
  if (name === 'team_start') {
    const settings = await loadUltrateamSettings();
    const checked = checkUltrateamProposal(withOutsideFolders(args, settings.outsideFolder), { outsideAllowed: settings.outsideAllowed });
    if (!checked.ok) return { success: false, error: `The team was not started:\n- ${checked.errors.join('\n- ')}` };
    const working = (await listChatUltrateams(conversationId)).find((team) => team.status === 'working' || team.status === 'paused');
    if (working) return { success: false, error: `This chat already has a team at work (${working.teamId}). Message it with team_message, or stop it with team_stop first.` };
    const record = await startUltrateam(conversationId, checked.team);
    enabledChats().add(workspaceCacheKey(conversationId));
    return { success: true, data: { teamId: record.teamId, members: record.members.map((member) => ({ name: member.name, role: member.role })),
      note: 'The team is at work. Its members wait without using the AI when they have nothing to do. Members\' questions arrive in this chat; the lead\'s accepted answer comes back here when the reviewer accepted the whole job. You can end your turn now.' } };
  }
  const team = await chatTeam(conversationId, args.teamId);
  if ('error' in team) return { success: false, error: team.error };
  if (name === 'team_status') return { success: true, data: await viewUltrateam(team) };
  if (name === 'team_message') {
    try {
      const sent = await withUltrateamBoard(team.teamId, (board) => board.supervisor().call('factory_message', {
        recipient: args.recipient, text: args.text, ...(args.kind ? { kind: args.kind } : {}), ...(args.replyTo ? { replyTo: args.replyTo } : {}),
      }));
      return { success: true, data: sent };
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
    if (state.conversationId && enabledChats().has(workspaceCacheKey(state.conversationId))) return [ULTRATEAM_TOOL_SET];
    return state.messages?.some(askedForTeam) ? [ULTRATEAM_TOOL_SET] : undefined;
  });
}
