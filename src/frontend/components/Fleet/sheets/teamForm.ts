import type { FleetTeamMemberRequest, FleetTeamStartRequest } from '@/shared/types/fleet';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { TranslationValues } from '@/frontend/i18n/core';

export type TeamRole = 'lead' | 'builder' | 'reviewer';
export const TEAM_ROLES: TeamRole[] = ['lead', 'builder', 'reviewer'];
export interface TeamMemberDraft {
  key: number;
  name: string;
  role: TeamRole;
  /** A model id on the team's machine; empty for the AI that machine uses for teams. */
  model: string;
}

export interface TeamFormProblem {
  id: string;
  key: TranslationKey;
  values?: TranslationValues;
}

/** The same rule the team's machine checks (`MEMBER_NAME` and the board's own names in services/ultrateam/teamSpec.ts). */
const MEMBER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/;
const BOARD_NAMES = new Set(['root', 'team', 'lead', 'supervisor', 'all', 'everyone']);

export function defaultTeam(): TeamMemberDraft[] {
  return [
    { key: 1, name: 'Ada', role: 'lead', model: '' },
    { key: 2, name: 'Linus', role: 'builder', model: '' },
    { key: 3, name: 'Grace', role: 'reviewer', model: '' },
  ];
}

/** What keeps the team from starting, in the order a person would fix it. */
export function teamFormProblems(members: readonly TeamMemberDraft[]): TeamFormProblem[] {
  const problems: TeamFormProblem[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const name = member.name.trim();
    if (!MEMBER_NAME.test(name)) problems.push({ id: `member:${member.key}`, key: name ? 'fleet.team.badName' : 'fleet.team.noName', values: { name } });
    else if (BOARD_NAMES.has(name.toLowerCase())) problems.push({ id: `member:${member.key}`, key: 'fleet.team.boardName', values: { name } });
    else if (seen.has(name.toLowerCase())) problems.push({ id: `member:${member.key}`, key: 'fleet.team.sameName', values: { name } });
    seen.add(name.toLowerCase());
  }
  const count = (role: TeamRole) => members.filter((member) => member.role === role).length;
  if (count('lead') !== 1) problems.push({ id: 'role:lead', key: 'fleet.team.oneLead' });
  if (count('builder') < 1) problems.push({ id: 'role:builder', key: 'fleet.team.oneBuilder' });
  if (count('reviewer') !== 1) problems.push({ id: 'role:reviewer', key: 'fleet.team.oneReviewer' });
  return problems;
}

export function teamStartRequest(goal: string, members: readonly TeamMemberDraft[], folder = ''): FleetTeamStartRequest {
  return {
    goal: goal.trim(),
    members: members.map((member): FleetTeamMemberRequest => ({
      name: member.name.trim(),
      role: member.role,
      ...(member.model ? { model: member.model } : {}),
    })),
    ...(folder ? { folder } : {}),
  };
}
