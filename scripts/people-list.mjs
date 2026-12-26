/**
 * The list of people of a FLUJO where people sign in, as it lies in
 * `<data>/accounts/accounts.json` (#573): the format, the rules for names and
 * passwords, and what makes a list valid. The app (`src/shared/types/accounts.ts`)
 * and the terminal command (`scripts/accounts-cli.mjs`) both judge a list with
 * `accountsFileSchema`, so neither can take a list for good that the other refuses.
 */
import { z } from 'zod';

export const ACCOUNTS_SCHEMA_VERSION = /** @type {const} */ (1);

/** Role of a person in the whole installation. */
export const INSTALLATION_ROLES = /** @type {const} */ (['admin', 'member']);

/**
 * Role of a person inside one team (Tier 1, #575).
 *
 * - `owner`: everything in the team's workspaces, and manages the team.
 * - `member`: reads, edits and runs everything in the team's workspaces (the
 *   "editor" role); cannot reveal secrets or manage the workspace itself.
 * - `viewer`: only looks. Cannot change, run or reveal anything.
 */
export const TEAM_ROLES = /** @type {const} */ (['owner', 'member', 'viewer']);

/** Only `member` gives access. `invited` has not accepted yet; `removed` is kept for the record. */
export const TEAM_MEMBER_STATES = /** @type {const} */ (['invited', 'member', 'removed']);

/**
 * Scopes of a personal API token. The same names as the single-owner policy
 * (`OWNER_SCOPES` in `ownerCredentials.ts`), so owner tokens copy over to the
 * first admin unchanged when multi-user mode is turned on. A token never gives
 * more than its person may do; scopes only narrow it.
 */
export const ACCOUNT_TOKEN_SCOPES = /** @type {const} */ ([
  'openai:read', 'openai:execute', 'mcp:access', 'control:admin', 'secrets:read', 'avatar:voice',
]);

export const USER_ID_PATTERN = /^u_[A-Za-z0-9_-]{16,64}$/;
export const TEAM_ID_PATTERN = /^t_[A-Za-z0-9_-]{16,64}$/;
/** Same rule as owner credential ids, so copied owner tokens keep their id. */
export const TOKEN_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Sign-in name: lower case, no spaces. Unique ignoring case. */
export const USER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Same rule as `WORKSPACE_NAME_PATTERN` in `src/utils/workspace.ts`. */
export const WORKSPACE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** SHA-256 of a token, lower-case hex. The token itself is never stored. */
export const TOKEN_DIGEST_PATTERN = /^[a-f0-9]{64}$/;

/**
 * scrypt settings for new password hashes (OWASP Password Storage Cheat Sheet,
 * NIST SP 800-63B-4). N = 2^logN. Needs about 128 MiB per hash, so callers pass
 * `maxmem` of at least {@link SCRYPT_MAXMEM_BYTES}.
 */
export const SCRYPT_PARAMETERS = Object.freeze({ logN: 17, r: 8, p: 1, saltBytes: 16, keyBytes: 32 });
export const SCRYPT_MAXMEM_BYTES = 256 * 1024 * 1024;
/**
 * `scrypt-v1$<logN>$<r>$<p>$<salt base64url>$<hash base64url>`. Older or weaker
 * settings still verify; the next successful sign-in stores a new hash with
 * {@link SCRYPT_PARAMETERS}.
 */
export const PASSWORD_HASH_PATTERN = /^scrypt-v1\$(1[4-9]|2[0-2])\$([1-9][0-9]?)\$([1-9][0-9]?)\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/;
export const PASSWORD_MIN_LENGTH = 15;
/** Upper bound keeps one hash cheap enough; NIST asks to allow at least 64. */
export const PASSWORD_MAX_LENGTH = 256;

export const timestampSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const generationSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const userIdSchema = z.string().regex(USER_ID_PATTERN);
const teamId = z.string().regex(TEAM_ID_PATTERN);
const displayName = z.string().trim().min(1).max(100);
export const workspaceNameSchema = z.string().regex(WORKSPACE_NAME_PATTERN)
  .refine(value => !WINDOWS_RESERVED_NAME.test(value), 'Reserved workspace name');

/**
 * A person. Never deleted, only disabled, so ownership and the audit trail keep
 * pointing at someone. `generation` goes up when the password changes or the
 * person is disabled; sessions made under an older generation stop working.
 */
export const accountUserSchema = z.object({
  id: userIdSchema,
  name: z.string().regex(USER_NAME_PATTERN),
  displayName,
  passwordHash: z.string().regex(PASSWORD_HASH_PATTERN),
  role: z.enum(INSTALLATION_ROLES),
  /** Admins always have host access; for members an admin may turn it on. */
  hostAccess: z.boolean(),
  disabled: z.boolean(),
  generation: generationSchema,
  createdAt: timestampSchema,
}).strict();

export const teamMemberSchema = z.object({
  userId: userIdSchema,
  role: z.enum(TEAM_ROLES),
  state: z.enum(TEAM_MEMBER_STATES),
}).strict();

/**
 * A team (Tier 1, #575). `generation` goes up when a member is removed or a
 * member's role changes, which cuts off that team's edit leases.
 */
export const accountTeamSchema = z.object({
  id: teamId,
  name: displayName,
  generation: generationSchema,
  members: z.array(teamMemberSchema).max(10_000),
  createdAt: timestampSchema,
}).strict().superRefine((team, context) => {
  if (new Set(team.members.map(member => member.userId)).size !== team.members.length) {
    context.addIssue({ code: 'custom', message: 'A person is listed twice in one team' });
  }
});

/** Who owns a workspace. A workspace without a record is "unassigned": admins only. */
export const workspaceOwnerSchema = z.discriminatedUnion('ownerType', [
  z.object({ ownerType: z.literal('user'), ownerId: userIdSchema, assignedAt: timestampSchema }).strict(),
  z.object({ ownerType: z.literal('team'), ownerId: teamId, assignedAt: timestampSchema }).strict(),
]);

/**
 * A personal API token for scripts, `/v1` and MCP clients. Only the SHA-256
 * digest is stored. Same fields as an owner credential plus the person it
 * belongs to, so owner tokens copy over unchanged.
 */
export const accountApiTokenSchema = z.object({
  id: z.string().regex(TOKEN_ID_PATTERN),
  userId: userIdSchema,
  label: z.string().trim().min(1).max(100).optional(),
  digest: z.string().regex(TOKEN_DIGEST_PATTERN),
  scopes: z.array(z.enum(ACCOUNT_TOKEN_SCOPES)).min(1).max(ACCOUNT_TOKEN_SCOPES.length)
    .refine(value => new Set(value).size === value.length, 'Duplicate scope'),
  issuedAt: timestampSchema,
  expiresAt: timestampSchema,
  revokedAt: timestampSchema.nullable(),
  /** Limits the token to one workspace (for example a paired voice device). */
  workspaceId: workspaceNameSchema.optional(),
}).strict().refine(value => value.expiresAt > value.issuedAt, 'A token must expire after it was issued');

/**
 * `<data>/accounts/accounts.json`.
 *
 * `revision` goes up by one on every write; the store refuses a write based on
 * an older revision (compare-and-swap inside its write queue), so two admin
 * pages cannot overwrite each other silently.
 */
export const accountsFileSchema = z.object({
  schemaVersion: z.literal(ACCOUNTS_SCHEMA_VERSION),
  enabled: z.boolean(),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  users: z.array(accountUserSchema).max(10_000),
  teams: z.array(accountTeamSchema).max(10_000),
  workspaces: z.record(workspaceNameSchema, workspaceOwnerSchema),
  apiTokens: z.array(accountApiTokenSchema).max(100_000),
}).strict().superRefine((file, context) => {
  const issue = (/** @type {string} */ message) => context.addIssue({ code: 'custom', message });
  const userIds = new Set(file.users.map(user => user.id));
  const teamIds = new Set(file.teams.map(team => team.id));
  if (userIds.size !== file.users.length) issue('Duplicate user id');
  if (new Set(file.users.map(user => user.name.toLowerCase())).size !== file.users.length) issue('Duplicate user name');
  if (teamIds.size !== file.teams.length) issue('Duplicate team id');
  if (new Set(file.apiTokens.map(token => token.id)).size !== file.apiTokens.length) issue('Duplicate token id');
  if (new Set(file.apiTokens.map(token => token.digest)).size !== file.apiTokens.length) issue('Duplicate token digest');
  for (const team of file.teams) {
    if (team.members.some(member => !userIds.has(member.userId))) issue(`Team ${team.id} lists an unknown person`);
  }
  for (const token of file.apiTokens) {
    if (!userIds.has(token.userId)) issue(`Token ${token.id} belongs to an unknown person`);
  }
  const workspaceNames = Object.keys(file.workspaces);
  if (new Set(workspaceNames.map(name => name.toLowerCase())).size !== workspaceNames.length) {
    issue('Two workspace owner records differ only by upper and lower case');
  }
  for (const [workspace, owner] of Object.entries(file.workspaces)) {
    const known = owner.ownerType === 'user' ? userIds.has(owner.ownerId) : teamIds.has(owner.ownerId);
    if (!known) issue(`Workspace ${workspace} has an unknown owner`);
  }
  // Nobody could manage the installation any more. Recovery is the server CLI.
  if (file.enabled && !file.users.some(user => user.role === 'admin' && !user.disabled)) {
    issue('Multi-user mode needs at least one active admin');
  }
});
