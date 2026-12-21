/**
 * Ultrateam (#1706 step 5): the team a chat's agent proposes, and how it maps
 * onto a FACTORY board. A team has one lead, at least one builder and exactly
 * one reviewer; work counts only once the reviewer accepts it (FACTORY's rule).
 * Members are FLUJO helpers by default; a member can instead be an outside
 * Claude Code or Codex worker, which only runs when the person allowed it.
 */

import { hostedCustomerOutsideWorkersRefusal } from '@/backend/services/security/hostedCustomer';
import type { ModelReasoningEffort } from '@/shared/types/model/provider';

export type UltrateamRole = 'lead' | 'builder' | 'reviewer';

export interface UltrateamApp {
  server: string;
  tools?: string[];
}

export interface UltrateamOutside {
  program: 'claude' | 'codex';
  /** The folder the outside worker works in, with full access to this computer. */
  folder: string;
}

export interface UltrateamMember {
  name: string;
  role: UltrateamRole;
  /** The AI this member uses; defaults to the lead's. */
  model?: string;
  /** Apps from the chat's own apps; a member never gets more. */
  apps?: UltrateamApp[];
  instructions?: string;
  outside?: UltrateamOutside;
  /** How hard this member's AI thinks (the model's own reasoning effort); default: the AI's saved setting. */
  effort?: ModelReasoningEffort;
  /** A linked FLUJO (Fleet) that runs this member's turns with its own AIs; default: this machine. */
  machineId?: string;
}

export interface UltrateamProposal {
  goal: string;
  members: UltrateamMember[];
  /** Parts of what counts as done, ticked off by the lead. */
  checklist?: string[];
}

export type FactoryRole = 'coordinator' | 'developer' | 'verifier';

export interface FactoryAgent {
  id: string;
  role: FactoryRole;
  parentId?: string;
  purpose: string;
}

export const MEMBER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/;
const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Every effort a FLUJO model can take; each model offers a part of them (getConversationModelCapabilities). */
export const ULTRATEAM_EFFORTS: readonly ModelReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const RESERVED = new Set(['root', 'team', 'lead', 'supervisor', 'all', 'everyone']);
const ROLE_WORDS: Record<string, UltrateamRole> = {
  lead: 'lead', leader: 'lead', coordinator: 'lead', orchestrator: 'lead', manager: 'lead',
  builder: 'builder', developer: 'builder', worker: 'builder', writer: 'builder', researcher: 'builder', member: 'builder',
  reviewer: 'reviewer', verifier: 'reviewer', critic: 'reviewer', checker: 'reviewer', auditor: 'reviewer',
};
const GOAL_LIMIT = 20_000;
export const INSTRUCTIONS_LIMIT = 8_000;

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function roleOf(value: unknown): UltrateamRole | undefined {
  return ROLE_WORDS[text(value).toLowerCase()];
}

function appsOf(value: unknown, name: string): UltrateamApp[] | { error: string } | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) return { error: `${name}: apps is a list of {server, tools?}.` };
  const apps: UltrateamApp[] = [];
  for (const item of value) {
    const entry = typeof item === 'string' ? { server: item } : item as { server?: unknown; tools?: unknown };
    const server = text(entry?.server);
    if (!server) return { error: `${name}: every app needs its server name.` };
    if (entry.tools !== undefined && (!Array.isArray(entry.tools) || entry.tools.some((tool) => typeof tool !== 'string' || !tool.trim()))) {
      return { error: `${name}: the tools of "${server}" are a list of tool names.` };
    }
    apps.push({ server, ...(Array.isArray(entry.tools) ? { tools: (entry.tools as string[]).map((tool) => tool.trim()) } : {}) });
  }
  return apps;
}

interface MemberContext {
  /** Lower-case names already in the team. */
  taken: Set<string>;
  outsideAllowed?: boolean;
  /** Its place in the list, to name a member that has no name. */
  index?: number;
}

/**
 * Checks one member as an agent or a person wrote it: its name (one word,
 * unique, not one the board uses), role, AI, effort, machine, apps,
 * instructions and whether it is an outside worker. The first problem is named.
 */
export function checkUltrateamMember(input: unknown, context: MemberContext): { ok: true; member: UltrateamMember } | { ok: false; error: string; role?: UltrateamRole } {
  const entry = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const name = text(entry.name ?? entry.id);
  const label = name || `member ${(context.index ?? 0) + 1}`;
  const fail = (error: string) => ({ ok: false as const, error });
  if (!MEMBER_NAME.test(name)) return fail(`${label}: a name is one word of letters, digits, dot, dash or underscore (at most 48).`);
  if (RESERVED.has(name.toLowerCase())) return fail(`${name}: this name is taken by the board; choose another.`);
  if (context.taken.has(name.toLowerCase())) return fail(`${name}: two members have this name.`);
  const role = roleOf(entry.role);
  if (!role) return fail(`${name}: role is lead, builder or reviewer.`);
  const apps = appsOf(entry.apps, name);
  if (apps && 'error' in apps) return fail(apps.error);
  const instructions = text(entry.instructions);
  if (instructions.length > INSTRUCTIONS_LIMIT) return fail(`${name}: keep the instructions under ${INSTRUCTIONS_LIMIT} characters.`);
  const effort = text(entry.effort).toLowerCase();
  if (effort && !ULTRATEAM_EFFORTS.includes(effort as ModelReasoningEffort)) return fail(`${name}: effort is one of ${ULTRATEAM_EFFORTS.join(', ')}.`);
  const machineId = text(entry.machineId);
  if (machineId && !MACHINE_ID.test(machineId)) return fail(`${name}: machineId is the id of a linked machine (Fleet shows it).`);
  if (machineId && apps) return fail(`${name}: apps are this computer's own; a member on another machine works with the team's board only. Leave out apps or machineId.`);
  let outside: UltrateamOutside | undefined;
  if (entry.outside !== undefined && entry.outside !== null && entry.outside !== false) {
    const spec = entry.outside as { program?: unknown; folder?: unknown };
    const program = text(spec.program).toLowerCase();
    const folder = text(spec.folder);
    // A member that cannot be an outside worker still holds its role, so the team's roles are not named as missing too.
    const failOutside = (error: string) => ({ ok: false as const, error, role });
    const hostedRefusal = hostedCustomerOutsideWorkersRefusal();
    if (hostedRefusal) return failOutside(`${name}: ${hostedRefusal} Make ${name} a FLUJO member.`);
    if (!context.outsideAllowed) return failOutside(`${name}: outside workers (Claude Code or Codex with full access to this computer) are switched off. Make ${name} a FLUJO member, or ask the person to allow outside workers.`);
    if (program !== 'claude' && program !== 'codex') return failOutside(`${name}: an outside worker runs claude or codex.`);
    if (!folder) return failOutside(`${name}: an outside worker needs the folder it may work in.`);
    if (role === 'lead') return failOutside(`${name}: the lead is always a FLUJO member, so the chat hears from it.`);
    if (machineId) return failOutside(`${name}: an outside worker runs on this computer; leave out machineId.`);
    outside = { program: program as 'claude' | 'codex', folder };
  }
  return { ok: true, member: {
    name, role, ...(text(entry.model) ? { model: text(entry.model) } : {}), ...(effort ? { effort: effort as ModelReasoningEffort } : {}),
    ...(machineId ? { machineId } : {}), ...(apps ? { apps } : {}), ...(instructions ? { instructions } : {}), ...(outside ? { outside } : {}),
  } };
}

/**
 * Checks a proposal as an agent wrote it. Everyday role words ("developer",
 * "critic") are read as the matching role; every problem is named, so the agent
 * can fix it in one go.
 */
export function checkUltrateamProposal(input: unknown, options: { outsideAllowed?: boolean } = {}): { ok: true; team: UltrateamProposal } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const raw = (input && typeof input === 'object' ? input : {}) as { goal?: unknown; members?: unknown; checklist?: unknown };
  const goal = text(raw.goal);
  if (!goal) errors.push('goal: say what the team should achieve.');
  else if (goal.length > GOAL_LIMIT) errors.push(`goal: keep it under ${GOAL_LIMIT} characters.`);
  const members: UltrateamMember[] = [];
  const roles: UltrateamRole[] = [];
  const taken = new Set<string>();
  if (!Array.isArray(raw.members) || !raw.members.length) errors.push('members: list the team: one lead, at least one builder and one reviewer.');
  for (const [index, item] of (Array.isArray(raw.members) ? raw.members : []).entries()) {
    const checked = checkUltrateamMember(item, { taken, outsideAllowed: options.outsideAllowed, index });
    const name = text((item as { name?: unknown } | null)?.name ?? (item as { id?: unknown } | null)?.id);
    if (MEMBER_NAME.test(name) && !RESERVED.has(name.toLowerCase())) taken.add(name.toLowerCase());
    if (!checked.ok) {
      errors.push(checked.error);
      if (checked.role) roles.push(checked.role);
      continue;
    }
    members.push(checked.member);
    roles.push(checked.member.role);
  }
  const count = (role: UltrateamRole) => roles.filter((candidate) => candidate === role).length;
  if (Array.isArray(raw.members) && raw.members.length) {
    if (count('lead') !== 1) errors.push(`The team needs exactly one lead (it has ${count('lead')}).`);
    if (count('reviewer') !== 1) errors.push(`The team needs exactly one reviewer (it has ${count('reviewer')}).`);
    if (count('builder') < 1) errors.push('The team needs at least one builder.');
  }
  let checklist: string[] | undefined;
  if (raw.checklist !== undefined) {
    if (!Array.isArray(raw.checklist) || raw.checklist.some((item) => typeof item !== 'string')) errors.push('checklist: a list of short texts.');
    else checklist = (raw.checklist as string[]).map((item) => item.trim()).filter(Boolean);
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, team: { goal, members, ...(checklist?.length ? { checklist } : {}) } };
}

/** The board's agents: the lead under root, builders and the reviewer under the lead. */
export function factoryAgentsFor(team: UltrateamProposal): FactoryAgent[] {
  const lead = team.members.find((member) => member.role === 'lead')!;
  const purpose = (member: UltrateamMember) => member.instructions ?? team.goal;
  return [
    { id: lead.name, role: 'coordinator', purpose: purpose(lead) },
    ...team.members.filter((member) => member.role === 'builder').map((member) => ({ id: member.name, role: 'developer' as const, parentId: lead.name, purpose: purpose(member) })),
    ...team.members.filter((member) => member.role === 'reviewer').map((member) => ({ id: member.name, role: 'verifier' as const, parentId: lead.name, purpose: purpose(member) })),
  ];
}
