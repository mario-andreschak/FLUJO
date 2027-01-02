import { randomBytes } from 'node:crypto';
import { ZodError } from 'zod';
import {
  ACCOUNTS_SCHEMA_VERSION, ACCOUNT_TOKEN_SCOPES, INSTALLATION_ROLES, USER_NAME_PATTERN, WORKSPACE_NAME_PATTERN,
  type AccountApiToken, type AccountTokenScope, type AccountUser, type AccountsFile, type InstallationRole,
} from '@/shared/types/accounts';
import { signInNameFrom } from '@/shared/types/accountRules';
import { createLogger } from '@/utils/logger';
import { DEFAULT_WORKSPACE } from '@/utils/workspace';
import type { OwnerPolicy } from '@/backend/services/security/ownerCredentials';
import { mayManageAccounts, mayTransferWorkspace } from './access';
import { hashPassword, passwordProblem } from './passwords';
import { didPeopleSignInBefore } from './earlierSignIn';
import { AccountsConflictError, appendAudit, loadAccountsState, mutateAccounts, noteSignInIsOff, type AccountsMutation } from './store';
import { endAllSessions, endSessionsForUser } from './sessions';
import { DEFAULT_TOKEN_LIFETIME_MS, issueAccountToken, ownerTokensFor } from './tokens';
import { RefusedError, type ProblemCode, type ProblemValues } from '@/shared/refusal';

const log = createLogger('backend/services/accounts/admin');

/**
 * What admins (and the server command line) can change about accounts (#574):
 * turning multi-user mode on and off, people, workspace owners and API tokens.
 * Every change is one atomic write of `accounts.json` plus one audit line.
 */

/** The code first: without one the person reads the words for other programs behind "Details". */
export class AccountInputError extends RefusedError {
  constructor(code: ProblemCode | undefined, message: string, status = 400, values?: ProblemValues) {
    super(message, status, code, values);
  }
}

/** A person as the admin page shows them: never the password hash. */
export interface PublicUser {
  readonly id: string;
  readonly name: string;
  readonly displayName: string;
  readonly role: InstallationRole;
  readonly hostAccess: boolean;
  readonly disabled: boolean;
  readonly createdAt: number;
}

export function publicUser(user: AccountUser): PublicUser {
  return {
    id: user.id, name: user.name, displayName: user.displayName, role: user.role,
    hostAccess: user.role === 'admin' || user.hostAccess, disabled: user.disabled, createdAt: user.createdAt,
  };
}

/** A token as its person sees it: never the digest. */
export interface PublicToken {
  readonly id: string;
  readonly label?: string;
  readonly scopes: readonly AccountTokenScope[];
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly workspaceId?: string;
}

export function publicToken(token: AccountApiToken): PublicToken {
  return {
    id: token.id, ...(token.label ? { label: token.label } : {}), scopes: token.scopes, issuedAt: token.issuedAt,
    expiresAt: token.expiresAt, revokedAt: token.revokedAt, ...(token.workspaceId ? { workspaceId: token.workspaceId } : {}),
  };
}

function newUserId(): string {
  return `u_${randomBytes(12).toString('base64url')}`;
}

function cleanName(value: unknown): string {
  const name = typeof value === 'string' ? signInNameFrom(value) : '';
  if (!USER_NAME_PATTERN.test(name)) {
    throw new AccountInputError('SIGN_IN_NAME_UNUSABLE', 'Use a sign-in name of 1 to 64 lower-case letters, digits, dots, dashes or underscores, starting with a letter or digit.');
  }
  return name;
}

function cleanDisplayName(value: unknown, fallback: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > 100) throw new AccountInputError('NAME_TOO_LONG', 'Use a display name of at most 100 characters.');
  return text || fallback;
}

function checkPassword(password: unknown, names: readonly string[]): string {
  const problem = passwordProblem(typeof password === 'string' ? password : '', names);
  if (problem) throw new AccountInputError(problem.code, problem.error, 400, problem.values);
  return password as string;
}

/** Turn a schema refusal (for example "no active admin left") into a plain answer. */
async function write(change: (current: AccountsFile | null) => AccountsFile | Promise<AccountsFile>,
  options: AccountsMutation = {}): Promise<AccountsFile> {
  try {
    return await mutateAccounts(change, options);
  } catch (error) {
    if (error instanceof ZodError) {
      const issue = error.issues[0]?.message ?? 'The change is not valid.';
      throw /active admin/.test(issue)
        ? new AccountInputError('LAST_ADMIN', 'There must always be at least one active admin.') : new AccountInputError(undefined, issue);
    }
    throw error;
  }
}

async function enabledAccounts(): Promise<AccountsFile> {
  const state = await loadAccountsState();
  if (state.mode !== 'on') throw new AccountInputError('MULTI_USER_OFF', 'Multi-user mode is off.', 409);
  return state.accounts;
}

export interface EnableInput {
  readonly name?: unknown;
  readonly displayName?: unknown;
  readonly password?: unknown;
}

export interface EnableContext {
  /** Every workspace that exists now; each one without an owner goes to the first admin. */
  readonly workspaces: readonly string[];
  /** Owner policy tokens to copy to the first admin, so scripts keep working. */
  readonly ownerPolicy?: OwnerPolicy | null;
  readonly actorUserId?: string | null;
  readonly now?: number;
}

/**
 * Turn multi-user mode on. Whoever does it is an admin with this name and
 * password and gets every workspace without an owner and the owner policy
 * tokens. People from last time stay on the list; one of them with the same
 * name signs in with this password from now on. Without a name it only
 * switches on again, for the people from last time.
 *
 * While the list of people is not there, a name and password start a new list
 * and no name goes on with the list that lies here now. What belonged to people
 * of the old list stays without an owner, so an admin can give it to somebody.
 */
export async function enableMultiUser(input: EnableInput, context: EnableContext):
  Promise<{ accounts: AccountsFile; createdAdmin: AccountUser | null }> {
  const now = context.now ?? Date.now();
  const before = await loadAccountsState();
  if (before.mode === 'on') return { accounts: before.accounts, createdAdmin: null };
  const isListGone = before.mode === 'damaged';
  const reuse = input.name === undefined && (isListGone ? before.problem === 'other'
    : before.accounts?.users.some(user => user.role === 'admin' && !user.disabled) === true);
  let admin: AccountUser | null = null;
  if (!reuse) {
    const name = cleanName(input.name);
    const displayName = cleanDisplayName(input.displayName, name);
    const passwordHash = await hashPassword(checkPassword(input.password, [name, displayName]));
    admin = {
      id: newUserId(), name, displayName, passwordHash, role: 'admin', hostAccess: true, disabled: false,
      generation: 1, createdAt: now,
    };
  }
  let isKnown = false;
  const next = await write(current => {
    if (admin && current?.enabled) throw new AccountsConflictError();
    const file: AccountsFile = current ?? {
      schemaVersion: ACCOUNTS_SCHEMA_VERSION, enabled: true, revision: 0, users: [], teams: [], workspaces: {}, apiTokens: [],
    };
    file.enabled = true;
    if (admin) {
      const earlier = file.users.find(user => user.name === admin!.name);
      isKnown = earlier !== undefined;
      if (earlier) {
        const { id, createdAt, generation } = earlier;
        const displayName = cleanDisplayName(input.displayName, earlier.displayName);
        admin = Object.assign(earlier, admin, { id, createdAt, displayName, generation: generation + 1 });
      } else file.users.push(admin);
      const firstAdmin = admin;
      for (const workspace of isListGone ? [DEFAULT_WORKSPACE] : context.workspaces) {
        if (WORKSPACE_NAME_PATTERN.test(workspace) && !Object.prototype.hasOwnProperty.call(file.workspaces, workspace)) {
          file.workspaces[workspace] = { ownerType: 'user', ownerId: firstAdmin.id, assignedAt: now };
        }
      }
      const known = new Set(file.apiTokens.flatMap(token => [token.id, token.digest]));
      for (const token of context.ownerPolicy && !isListGone ? ownerTokensFor(context.ownerPolicy, firstAdmin.id) : []) {
        if (!known.has(token.id) && !known.has(token.digest)) file.apiTokens.push(token);
      }
    }
    return file;
  }, isListGone ? { goOnWith: reuse ? 'the-list-here' : 'a-new-list' } : {});
  if (isListGone) await endAllSessions();
  const actor = context.actorUserId ?? null;
  if (admin) {
    await appendAudit({ action: isKnown ? 'password-changed' : 'user-added', actorUserId: actor, target: { type: 'user', id: admin.id }, detail: { role: 'admin' } });
  }
  await appendAudit({ action: 'mode-enabled', actorUserId: actor ?? admin?.id ?? null, target: { type: 'installation', id: 'accounts' } });
  log.info('Multi-user mode was turned on.');
  return { accounts: next, createdAdmin: admin };
}

/** Turn multi-user mode off. Nothing moves; everyone is signed out; the records stay for next time. Where it is off already, FLUJO stops asking. */
export async function disableMultiUser(actorUserId: string | null): Promise<void> {
  const state = await loadAccountsState();
  if (state.mode !== 'on') {
    if (await didPeopleSignInBefore()) await noteSignInIsOff();
    return;
  }
  await write(current => ({ ...current!, enabled: false }));
  await endAllSessions();
  await appendAudit({ action: 'mode-disabled', actorUserId, target: { type: 'installation', id: 'accounts' } });
  log.info('Multi-user mode was turned off; FLUJO is a single-user installation again.');
}

export interface AddUserInput {
  readonly name?: unknown;
  readonly displayName?: unknown;
  readonly password?: unknown;
  readonly role?: unknown;
  readonly hostAccess?: unknown;
  /** The team they are in from the start. */
  readonly teamId?: unknown;
}

export async function addUser(input: AddUserInput, actorUserId: string | null, now = Date.now()): Promise<PublicUser> {
  await enabledAccounts();
  const name = cleanName(input.name);
  const displayName = cleanDisplayName(input.displayName, String(input.name).trim());
  const role: InstallationRole = INSTALLATION_ROLES.includes(input.role as InstallationRole) ? input.role as InstallationRole : 'member';
  const passwordHash = await hashPassword(checkPassword(input.password, [name, displayName]));
  const user: AccountUser = {
    id: newUserId(), name, displayName, passwordHash, role, hostAccess: role === 'admin' || input.hostAccess === true,
    disabled: false, generation: 1, createdAt: now,
  };
  await write(current => {
    if (current!.users.some(existing => existing.name === name)) throw new AccountInputError('SIGN_IN_NAME_TAKEN', 'That sign-in name is already taken.', 409);
    const { teamId } = input;
    if (typeof teamId === 'string' && !current!.teams.some(team => team.id === teamId)) throw new AccountInputError('TEAM_GONE', 'No such team.', 404);
    const teams = current!.teams.map(team => team.id === teamId
      ? { ...team, members: [...team.members, { userId: user.id, role: 'member' as const, state: 'member' as const }] } : team);
    return { ...current!, teams, users: [...current!.users, user] };
  });
  await appendAudit({ action: 'user-added', actorUserId, target: { type: 'user', id: user.id },
    detail: { role, ...(typeof input.teamId === 'string' ? { teamId: input.teamId } : {}) } });
  return publicUser(user);
}

export interface UserChange {
  /** What they sign in with. */
  readonly name?: unknown;
  readonly disabled?: unknown;
  readonly role?: unknown;
  readonly hostAccess?: unknown;
  readonly displayName?: unknown;
  readonly password?: unknown;
}

/**
 * Change one person. Disabling, a new password or taking rights away raises their
 * generation, which ends their sessions at once; they sign in anew.
 */
export async function changeUser(userId: string, change: UserChange, actorUserId: string | null,
  expectedRevision?: number): Promise<PublicUser> {
  const accounts = await enabledAccounts();
  const existing = accounts.users.find(user => user.id === userId);
  if (!existing) throw new AccountInputError('PERSON_GONE', 'No such person.', 404);
  const passwordHash = change.password === undefined ? undefined
    : await hashPassword(checkPassword(change.password, [existing.name, existing.displayName]));
  let updated: AccountUser | undefined;
  const audits: Array<Parameters<typeof appendAudit>[0]> = [];
  await write(current => {
    const users = current!.users.map(user => {
      if (user.id !== userId) return user;
      const next = { ...user };
      if (typeof change.disabled === 'boolean' && change.disabled !== user.disabled) {
        next.disabled = change.disabled;
        if (change.disabled) next.generation += 1;
        audits.push({ action: change.disabled ? 'user-disabled' : 'user-enabled', actorUserId, target: { type: 'user', id: userId } });
      }
      if (INSTALLATION_ROLES.includes(change.role as InstallationRole) && change.role !== user.role) {
        next.role = change.role as InstallationRole;
        if (next.role === 'member') next.generation += 1;
        audits.push({ action: 'user-changed', actorUserId, target: { type: 'user', id: userId }, detail: { role: next.role } });
      }
      if (typeof change.hostAccess === 'boolean' && change.hostAccess !== user.hostAccess) {
        next.hostAccess = change.hostAccess;
        if (!next.hostAccess) next.generation += 1;
        audits.push({ action: 'user-changed', actorUserId, target: { type: 'user', id: userId }, detail: { hostAccess: next.hostAccess } });
      }
      if (change.displayName !== undefined) next.displayName = cleanDisplayName(change.displayName, user.displayName);
      if (change.name !== undefined && cleanName(change.name) !== user.name) {
        next.name = cleanName(change.name);
        if (current!.users.some(other => other.name === next.name)) throw new AccountInputError('SIGN_IN_NAME_TAKEN', 'That sign-in name is already taken.', 409);
        audits.push({ action: 'user-changed', actorUserId, target: { type: 'user', id: userId }, detail: { name: next.name } });
      }
      if (passwordHash) {
        next.passwordHash = passwordHash;
        next.generation += 1;
        audits.push({ action: 'password-changed', actorUserId, target: { type: 'user', id: userId } });
      }
      updated = next;
      return next;
    });
    return { ...current!, users };
  }, { expectedRevision });
  if (updated && updated.generation !== existing.generation) await endSessionsForUser(userId);
  for (const audit of audits) await appendAudit(audit);
  return publicUser(updated!);
}

/**
 * Takes a person off the list for good. Their own workspaces, with everything in them, belong to `heir` from then on;
 * with `deletesWorkspaces` these go into the trash of that person. Their sign-ins and tokens end.
 */
export async function removeUser(userId: string, heir: AccountUser, deletesWorkspaces: boolean, now = Date.now()): Promise<void> {
  if (userId === heir.id) throw new AccountInputError('NOT_FOR_YOURSELF', 'Somebody else has to take you off the list.', 409);
  let theirs: string[] = [];
  let removed = '';
  await write(current => {
    const person = current!.users.find(user => user.id === userId);
    if (!person) throw new AccountInputError('PERSON_GONE', 'No such person.', 404);
    removed = person.name;
    theirs = Object.entries(current!.workspaces).filter(([, owner]) => owner.ownerType === 'user' && owner.ownerId === userId).map(([name]) => name);
    const own = Object.fromEntries(theirs.map(name => [name, { ownerType: 'user' as const, ownerId: heir.id, assignedAt: now }]));
    return {
      ...current!,
      users: current!.users.filter(user => user.id !== userId),
      teams: current!.teams.map(team => team.members.some(member => member.userId === userId)
        ? { ...team, generation: team.generation + 1, members: team.members.filter(member => member.userId !== userId) } : team),
      workspaces: { ...current!.workspaces, ...own },
      apiTokens: current!.apiTokens.filter(token => token.userId !== userId),
    };
  });
  await endSessionsForUser(userId);
  await appendAudit({ action: 'user-removed', actorUserId: heir.id, target: { type: 'user', id: userId }, detail: { name: removed, workspaces: theirs.length, deletesWorkspaces } });
  if (!deletesWorkspaces) return;
  const { deleteWorkspace } = await import('@/backend/services/workspace/workspaceDeletion');
  for (const name of theirs) if (name !== DEFAULT_WORKSPACE) await deleteWorkspace(name, heir.id);
}

/** Store a new hash for a person after a successful sign-in with older hash settings. */
export async function upgradePasswordHash(userId: string, passwordHash: string): Promise<void> {
  await write(current => ({
    ...current!,
    users: current!.users.map(user => user.id === userId ? { ...user, passwordHash } : user),
  }));
}

/**
 * Give a workspace to a person, or to a team when `ownerType` is `team`
 * (#575). `actor` must be allowed to (admins may assign any workspace,
 * including unassigned ones). `null` as the actor is the server command line.
 */
export async function assignWorkspace(workspace: string, ownerId: string, actor: AccountUser | null,
  now = Date.now(), ownerType: 'user' | 'team' = 'user'): Promise<void> {
  const accounts = await enabledAccounts();
  if (!WORKSPACE_NAME_PATTERN.test(workspace)) throw new AccountInputError('WORKSPACE_GONE', 'Unknown workspace.', 404);
  const known = ownerType === 'user'
    ? accounts.users.some(user => user.id === ownerId)
    : accounts.teams.some(team => team.id === ownerId);
  if (!known) throw ownerType === 'user' ? new AccountInputError('PERSON_GONE', 'No such person.', 404) : new AccountInputError('TEAM_GONE', 'No such team.', 404);
  if (actor && !mayTransferWorkspace(accounts, actor, workspace, { ownerType, ownerId })) {
    throw new AccountInputError('WORKSPACE_GONE', 'Unknown workspace.', 404);
  }
  await write(current => ({
    ...current!,
    workspaces: { ...current!.workspaces, [workspace]: { ownerType, ownerId, assignedAt: now } },
  }));
  await appendAudit({ action: 'workspace-owner-changed', actorUserId: actor?.id ?? null, target: { type: 'workspace', id: workspace }, detail: { ownerType, ownerId } });
}

/**
 * A new workspace belongs to the person who created it, or to the team they
 * created it for (#575; the caller checked `mayCreateWorkspaceFor`). No-op
 * while the mode is off.
 */
export async function recordWorkspaceCreated(workspace: string, creatorUserId: string | null, now = Date.now(),
  teamId?: string): Promise<void> {
  const state = await loadAccountsState();
  if (state.mode !== 'on' || !creatorUserId) return;
  await write(current => ({
    ...current!,
    workspaces: {
      ...current!.workspaces,
      [workspace]: teamId
        ? { ownerType: 'team', ownerId: teamId, assignedAt: now }
        : { ownerType: 'user', ownerId: creatorUserId, assignedAt: now },
    },
  }));
  await appendAudit({ action: 'workspace-owner-changed', actorUserId: creatorUserId, target: { type: 'workspace', id: workspace },
    detail: teamId ? { created: true, ownerType: 'team', ownerId: teamId } : { created: true } });
}

/** Drop the owner record of a deleted workspace. No-op while the mode is off. */
export async function recordWorkspaceDeleted(name: string): Promise<void> {
  const state = await loadAccountsState();
  if (state.mode === 'off' && !state.accounts) return;
  const accounts = state.accounts;
  if (!accounts || !Object.prototype.hasOwnProperty.call(accounts.workspaces, name)) return;
  await write(current => {
    const workspaces = { ...current!.workspaces };
    delete workspaces[name];
    return { ...current!, workspaces };
  });
}

export function mayAdminister(user: AccountUser | null): boolean {
  return user !== null && mayManageAccounts(user);
}

export interface TokenInput {
  readonly label?: unknown;
  readonly scopes?: unknown;
  readonly expiresInDays?: unknown;
}

/** Make a personal API token. The plain token is returned once. */
export async function createToken(userId: string, input: TokenInput, now = Date.now()): Promise<{ token: string; record: PublicToken }> {
  await enabledAccounts();
  const scopes = Array.isArray(input.scopes)
    ? ACCOUNT_TOKEN_SCOPES.filter(scope => (input.scopes as unknown[]).includes(scope))
    : ['openai:read', 'openai:execute', 'mcp:access'] as AccountTokenScope[];
  if (scopes.length === 0) throw new AccountInputError('token-needs-permission', 'Choose at least one permission for the token.');
  const days = typeof input.expiresInDays === 'number' && Number.isFinite(input.expiresInDays) ? input.expiresInDays : 365;
  const label = typeof input.label === 'string' && input.label.trim() ? input.label.trim().slice(0, 100) : undefined;
  const { token, record } = issueAccountToken({
    userId, scopes, ...(label ? { label } : {}),
    expiresAt: now + Math.max(1, Math.min(days * 24 * 60 * 60 * 1000, DEFAULT_TOKEN_LIFETIME_MS)),
  }, now);
  await write(current => ({ ...current!, apiTokens: [...current!.apiTokens, record] }));
  await appendAudit({ action: 'token-issued', actorUserId: userId, target: { type: 'token', id: record.id } });
  return { token, record: publicToken(record) };
}

/** Revoke a token. People revoke their own; admins any. */
export async function revokeToken(tokenId: string, actor: AccountUser, now = Date.now()): Promise<void> {
  const accounts = await enabledAccounts();
  const token = accounts.apiTokens.find(candidate => candidate.id === tokenId);
  if (!token || (token.userId !== actor.id && !mayManageAccounts(actor))) throw new AccountInputError('TOKEN_GONE', 'No such token.', 404);
  if (token.revokedAt !== null) return;
  await write(current => ({
    ...current!,
    apiTokens: current!.apiTokens.map(candidate => candidate.id === tokenId ? { ...candidate, revokedAt: now } : candidate),
  }));
  await appendAudit({ action: 'token-revoked', actorUserId: actor.id, target: { type: 'token', id: tokenId } });
}
