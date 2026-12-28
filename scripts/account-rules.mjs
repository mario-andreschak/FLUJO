/**
 * The rules a page needs before it sends a name, a password or a role: the
 * list of people (`scripts/people-list.mjs`) judges with the same ones. Without
 * the format of the list, so that a page does not load it.
 */

/**
 * Role of a person inside one team (Tier 1, #575).
 *
 * - `owner`: everything in the team's workspaces, and manages the team.
 * - `member`: reads, edits and runs everything in the team's workspaces (the
 *   "editor" role); cannot reveal secrets or manage the workspace itself.
 * - `viewer`: only looks. Cannot change, run or reveal anything.
 */
export const TEAM_ROLES = /** @type {const} */ (['owner', 'member', 'viewer']);

export const PASSWORD_MIN_LENGTH = 15;

/** Upper bound keeps one hash cheap enough; NIST asks to allow at least 64. */
export const PASSWORD_MAX_LENGTH = 256;

/** Sign-in name: lower case, no spaces. Unique ignoring case. */
export const USER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
