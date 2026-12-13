/**
 * Ultrateam (#1706 step 5): the team a chat's agent proposes, and how it maps
 * onto a FACTORY board. A team has one lead, at least one builder and exactly
 * one reviewer; work counts only once the reviewer accepts it (FACTORY's rule).
 * Members are FLUJO helpers by default; a member can instead be an outside
 * Claude Code or Codex worker, which only runs when the person allowed it.
 */

import { hostedCustomerOutsideWorkersRefusal } from '@/backend/services/security/hostedCustomer';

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

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/;
const RESERVED = new Set(['root', 'team', 'lead', 'supervisor', 'all', 'everyone']);
const ROLE_WORDS: Record<string, UltrateamRole> = {
  lead: 'lead', leader: 'lead', coordinator: 'lead', orchestrator: 'lead', manager: 'lead',
  builder: 'builder', developer: 'builder', worker: 'builder', writer: 'builder', researcher: 'builder', member: 'builder',
  reviewer: 'reviewer', verifier: 'reviewer', critic: 'reviewer', checker: 'reviewer', auditor: 'reviewer',
};
const GOAL_LIMIT = 20_000;
const INSTRUCTIONS_LIMIT = 8_000;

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
  const names = new Set<string>();
  if (!Array.isArray(raw.members) || !raw.members.length) errors.push('members: list the team: one lead, at least one builder and one reviewer.');
  for (const [index, item] of (Array.isArray(raw.members) ? raw.members : []).entries()) {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = text(entry.name ?? entry.id);
    const label = name || `member ${index + 1}`;
    if (!NAME.test(name)) { errors.push(`${label}: a name is one word of letters, digits, dot, dash or underscore (at most 48).`); continue; }
    if (RESERVED.has(name.toLowerCase())) { errors.push(`${name}: this name is taken by the board; choose another.`); continue; }
    if (names.has(name.toLowerCase())) { errors.push(`${name}: two members have this name.`); continue; }
    names.add(name.toLowerCase());
    const role = roleOf(entry.role);
    if (!role) { errors.push(`${name}: role is lead, builder or reviewer.`); continue; }
    const apps = appsOf(entry.apps, name);
    if (apps && 'error' in apps) { errors.push(apps.error); continue; }
    const instructions = text(entry.instructions);
    if (instructions.length > INSTRUCTIONS_LIMIT) { errors.push(`${name}: keep the instructions under ${INSTRUCTIONS_LIMIT} characters.`); continue; }
    let outside: UltrateamOutside | undefined;
    if (entry.outside !== undefined && entry.outside !== null && entry.outside !== false) {
      const spec = entry.outside as { program?: unknown; folder?: unknown };
      const program = text(spec.program).toLowerCase();
      const folder = text(spec.folder);
      const hostedRefusal = hostedCustomerOutsideWorkersRefusal();
      if (hostedRefusal) errors.push(`${name}: ${hostedRefusal} Make ${name} a FLUJO member.`);
      else if (!options.outsideAllowed) errors.push(`${name}: outside workers (Claude Code or Codex with full access to this computer) are switched off. Make ${name} a FLUJO member, or ask the person to allow outside workers.`);
      else if (program !== 'claude' && program !== 'codex') errors.push(`${name}: an outside worker runs claude or codex.`);
      else if (!folder) errors.push(`${name}: an outside worker needs the folder it may work in.`);
      else if (role === 'lead') errors.push(`${name}: the lead is always a FLUJO member, so the chat hears from it.`);
      else outside = { program: program as 'claude' | 'codex', folder };
    }
    members.push({ name, role, ...(text(entry.model) ? { model: text(entry.model) } : {}), ...(apps ? { apps } : {}),
      ...(instructions ? { instructions } : {}), ...(outside ? { outside } : {}) });
  }
  const count = (role: UltrateamRole) => members.filter((member) => member.role === role).length;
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
