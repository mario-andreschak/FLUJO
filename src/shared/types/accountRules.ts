/**
 * Role of a person inside one team (Tier 1, #575).
 *
 * - `owner`: everything in the team's workspaces, and manages the team.
 * - `member`: reads, edits and runs everything in the team's workspaces (the
 *   "editor" role); cannot reveal secrets or manage the workspace itself.
 * - `viewer`: only looks. Cannot change, run or reveal anything.
 */
export const TEAM_ROLES = ['owner', 'member', 'viewer'] as const;
export type TeamRole = typeof TEAM_ROLES[number];

export const PASSWORD_MIN_LENGTH = 15;

/** The code of a refusal: only people who may use the computer FLUJO runs on may do this. */
export const HOST_ACCESS_REQUIRED = 'HOST_ACCESS_REQUIRED';
