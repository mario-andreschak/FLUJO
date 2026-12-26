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

/** Upper bound keeps one hash cheap enough; NIST asks to allow at least 64. */
export const PASSWORD_MAX_LENGTH = 256;

/** Why a change of people, teams or a password is refused. The page has words for each one. */
export type AccountRefusal =
  | 'SIGN_IN_NAME_UNUSABLE' | 'SIGN_IN_NAME_TAKEN' | 'NAME_TOO_LONG'
  | 'PASSWORD_TOO_SHORT' | 'PASSWORD_TOO_LONG' | 'PASSWORD_TOO_EASY' | 'PASSWORD_IS_NAME'
  | 'PERSON_GONE' | 'PERSON_IS_OFF' | 'TEAM_GONE' | 'INVITATION_GONE' | 'WORKSPACE_GONE' | 'TOKEN_GONE'
  | 'LAST_ADMIN' | 'NOT_FOR_YOURSELF' | 'TEAM_OWNER_REQUIRED' | 'ADMIN_REQUIRED' | 'MULTI_USER_OFF' | 'ACCOUNTS_REFUSED';

/** Sign-in name: lower case, no spaces. Unique ignoring case. */
export const USER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** The name a person signs in with, made from what somebody typed: "Ana Maria" signs in as "ana-maria". */
export function signInNameFrom(typed: string): string {
  const name = typed.trim().toLowerCase();
  if (USER_NAME_PATTERN.test(name)) return name;
  return name.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss')
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64).replace(/-+$/, '');
}

/** The code of a refusal: only people who may use the computer FLUJO runs on may do this. */
export const HOST_ACCESS_REQUIRED = 'HOST_ACCESS_REQUIRED';
