import { z } from 'zod';
import {
  ACCOUNTS_SCHEMA_VERSION, TOKEN_DIGEST_PATTERN, generationSchema, timestampSchema, userIdSchema,
  type ACCOUNT_TOKEN_SCOPES, type INSTALLATION_ROLES, type TEAM_MEMBER_STATES,
  type accountApiTokenSchema, type accountTeamSchema, type accountUserSchema, type accountsFileSchema, type workspaceOwnerSchema,
} from '../../../scripts/people-list.mjs';

export { HOST_ACCESS_REQUIRED, type TeamRole } from './accountRules';
export * from '../../../scripts/people-list.mjs';

/**
 * Multi-user accounts: the stored data format and the shared vocabulary (#573).
 *
 * The design lives in `docs/architecture/multi-user-plan.md` and the security
 * contracts (sign-in, sessions, API tokens, encryption keys) in
 * `docs/architecture/multi-user-contracts.md`. Multi-user mode is opt-in: none
 * of this is there until somebody turns sign-in on, and it stays on until
 * somebody turns it off (`scripts/sign-in-note.mjs`).
 *
 * The list of people itself is in `scripts/people-list.mjs`, which the terminal
 * command shares. Everything here is pure data. Reading and writing the files is the job of
 * `src/backend/services/accounts/store.ts` (#574); the access rules are in
 * `src/backend/services/accounts/access.ts`.
 */

// ---------------------------------------------------------------------------
// Files under <data>/accounts/
// ---------------------------------------------------------------------------

/** Sits beside `workspaces/`, never inside it, so workspace backups and exports never include it. */
export const ACCOUNTS_DIRECTORY = 'accounts';
/** Mode switch, users, teams, workspace owners and API token digests. One atomic write changes them together. */
export const ACCOUNTS_FILE = 'accounts.json';
/** Last good copy of {@link ACCOUNTS_FILE}; read when the main file is broken. */
export const ACCOUNTS_BACKUP_FILE = 'accounts.json.bak';
/** Signed-in browser sessions (token digests only). Kept apart because it changes on every sign-in. */
export const SESSIONS_FILE = 'sessions.json';
/** One JSON object per line: sign-in, account, team and ownership changes. Never secrets. */
export const AUDIT_FILE = 'audit.jsonl';
/** When the audit file passes this size it moves to `audit.1.jsonl` (replacing the older one). Writing never fails because of size. */
export const AUDIT_ROTATE_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Roles, actions and route kinds
// ---------------------------------------------------------------------------

export type InstallationRole = typeof INSTALLATION_ROLES[number];
export type TeamMemberState = typeof TEAM_MEMBER_STATES[number];

/**
 * What a person wants to do with a workspace.
 *
 * - `read`: look at flows, models, chats, runs and settings (secrets stay masked).
 * - `edit`: create, change or delete things inside the workspace.
 * - `run`: start chats, flows, schedules and tools. Background work asks for this.
 * - `admin`: manage the workspace itself: its encryption password, revealing
 *   stored secrets in plain text, credential transfer, whole-workspace backup and
 *   restore, renaming or deleting it, and changing its owner.
 */
export const WORKSPACE_ACTIONS = ['read', 'edit', 'run', 'admin'] as const;
export type WorkspaceAction = typeof WORKSPACE_ACTIONS[number];
export interface WorkspaceOwnerName {
  kind: 'me' | 'person' | 'team';
  id: string;
  name: string;
}

/** What a person may do from a workspace: its own actions, use the computer FLUJO runs on, change the whole installation. */
export type WorkspaceRight = WorkspaceAction | 'host' | 'installation';

/**
 * Every HTTP route has exactly one kind (see `routeCapabilities.ts`).
 *
 * - `workspace`: reads or changes data inside the selected workspace. Needs
 *   access to that workspace.
 * - `host`: runs programs, or reads or changes files on the server machine
 *   outside workspace data. Needs host access (and access to the selected
 *   workspace when it selects one).
 * - `admin`: reads or changes settings of the whole installation. Admins only.
 * - `account`: about the signed-in person themself: sign in, sign out, the list
 *   of their own workspaces. Sign-in itself works without a session.
 * - `protocol`: called by another program that brings its own proof (OAuth
 *   state, webhook signature, worker bearer, instance challenge). Not tied to a
 *   browser session; the route keeps its own check.
 */
export const ROUTE_KINDS = ['workspace', 'host', 'admin', 'account', 'protocol'] as const;
export type RouteKind = typeof ROUTE_KINDS[number];

export type AccountTokenScope = typeof ACCOUNT_TOKEN_SCOPES[number];

// ---------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------

export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
/** Personal API token. Same format as owner tokens, so copied ones keep working. */
export const API_TOKEN_PATTERN = /^flo_v1_[A-Za-z0-9_-]{43}$/;
/** Browser session token (the cookie value). Distinct prefix from owner sessions (`flo_s1_`). */
export const SESSION_TOKEN_PATTERN = /^flo_a1_[A-Za-z0-9_-]{43}$/;

/** A browser session ends when it was not used for this long, at logout, at a password change or when rights of the person are taken away. */
export const ACCOUNT_SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
/** Cookie over HTTPS. `__Host-` makes the browser refuse it without Secure, Path=/ and no Domain. */
export const ACCOUNT_SESSION_COOKIE_HTTPS = '__Host-flujo-session';
/** Cookie over plain HTTP on this computer or a local network. */
export const ACCOUNT_SESSION_COOKIE_HTTP = 'flujo-session';

/** Wait after a failed sign-in: doubles per failure for that name, never more than the maximum. Clears on success or restart. */
export const SIGN_IN_DELAY_FIRST_MS = 1000;
export const SIGN_IN_DELAY_MAX_MS = 15 * 60 * 1000;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

export type AccountUser = z.infer<typeof accountUserSchema>;
export type AccountTeam = z.infer<typeof accountTeamSchema>;
export type WorkspaceOwner = z.infer<typeof workspaceOwnerSchema>;
export type AccountApiToken = z.infer<typeof accountApiTokenSchema>;
export type AccountsFile = z.infer<typeof accountsFileSchema>;

/** Why nobody can sign in although sign-in is on: the list is gone, cannot be read, or is not the one sign-in was turned on with. */
export type PeopleListProblem = 'missing' | 'damaged' | 'other';

/** One signed-in browser session. The cookie holds the token; only its digest is stored. */
export const accountSessionSchema = z.object({
  id: z.string().regex(SESSION_ID_PATTERN),
  digest: z.string().regex(TOKEN_DIGEST_PATTERN),
  userId: userIdSchema,
  /** The person's generation at sign-in. A different current generation ends the session. */
  userGeneration: generationSchema,
  issuedAt: timestampSchema,
  /** Last use, noted about once an hour. */
  usedAt: timestampSchema.optional(),
  expiresAt: timestampSchema,
  /** System and browser, such as "Android · Chrome". */
  device: z.string().max(100).optional(),
}).strict().refine(value => value.expiresAt > value.issuedAt
  && value.expiresAt - (value.usedAt ?? value.issuedAt) <= ACCOUNT_SESSION_IDLE_MS, 'Session lifetime is out of range');
export type AccountSession = z.infer<typeof accountSessionSchema>;

/** One place where a person is signed in, as Settings shows it. */
export interface SignedInDevice {
  id: string;
  device?: string;
  signedInAt: number;
  usedAt: number;
  isThis: boolean;
}

/** `<data>/accounts/sessions.json`. Expired sessions are dropped on the next write. */
export const sessionsFileSchema = z.object({
  schemaVersion: z.literal(ACCOUNTS_SCHEMA_VERSION),
  sessions: z.array(accountSessionSchema).max(100_000),
}).strict().superRefine((file, context) => {
  if (new Set(file.sessions.map(session => session.digest)).size !== file.sessions.length) {
    context.addIssue({ code: 'custom', message: 'Duplicate session digest' });
  }
});
export type SessionsFile = z.infer<typeof sessionsFileSchema>;

export const AUDIT_ACTIONS = [
  'mode-enabled', 'mode-disabled',
  'sign-in', 'sign-in-failed', 'sign-out',
  'user-added', 'user-changed', 'user-disabled', 'user-enabled', 'user-removed', 'password-changed',
  'token-issued', 'token-revoked',
  'team-created', 'team-changed', 'team-deleted', 'member-added', 'member-changed', 'member-removed',
  'workspace-owner-changed',
  /** Something was copied from one workspace into another (#575). Never with the secret values. */
  'item-copied',
  /** An app that reaches the whole computer was opened for everybody in a workspace, or that was taken back. */
  'app-opened', 'app-closed',
] as const;

/** One line of `audit.jsonl`. Details are short facts, never passwords, tokens or secrets. */
export const auditEventSchema = z.object({
  at: timestampSchema,
  action: z.enum(AUDIT_ACTIONS),
  /** Who did it; `null` for the server command line or FLUJO itself. */
  actorUserId: userIdSchema.nullable(),
  target: z.object({
    type: z.enum(['installation', 'user', 'team', 'workspace', 'token', 'session']),
    id: z.string().min(1).max(128),
  }).strict().optional(),
  detail: z.record(z.string().max(64), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).optional(),
}).strict();
export type AuditEvent = z.infer<typeof auditEventSchema>;

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/**
 * A signed-in person, resolved once per request from the session cookie or an
 * API token and carried next to the workspace in AsyncLocalStorage (#574). It
 * is never built from anything the browser claims (query, header, body).
 */
export type AccountPrincipal =
  | {
    readonly kind: 'session';
    readonly userId: string;
    readonly sessionId: string;
    /** The person's generation when the session was made. */
    readonly generation: number;
  }
  | {
    readonly kind: 'api-token';
    readonly userId: string;
    readonly tokenId: string;
    readonly scopes: readonly AccountTokenScope[];
    /** Set when the token is limited to one workspace. */
    readonly workspaceId?: string;
  };

/**
 * Scheduled runs, triggers, personas and waves have no signed-in person. They
 * act with the authority of the workspace owner and remember who started them
 * for the audit trail.
 */
export interface BackgroundActor {
  readonly kind: 'background';
  /** The person who set the work up, when known. */
  readonly startedBy?: string;
  /** It does one thing that person asked for, who might see the stored keys then. */
  readonly maySeeKeys?: true;
}

/** True only for a parsed file that turns multi-user mode on. A missing file means off. */
export function isMultiUserEnabled(file: Pick<AccountsFile, 'enabled'> | null | undefined): boolean {
  return file?.enabled === true;
}

/** Somebody who did something in a FLUJO with several people, by the name they had then. */
export interface Person {
  id: string;
  name: string;
}
