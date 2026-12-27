import { TEAM_ROLES, type TeamRole } from '@/shared/types/accountRules';
import { askForSession } from '@/frontend/services/sharedItems';
import { RequestError } from '@/frontend/utils/request';
import type {
  ApiResult, ApiToken, Loaded, PeopleList, Person, TeamCandidate, TeamMemberRow, TeamName, TeamRow, TeamsList,
} from './types';

export async function callApi(url: string, method: string, body: unknown, signal: AbortSignal): Promise<ApiResult> {
  const response = await fetch(url, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = await response.json();
    if (value && typeof value === 'object') parsed = { ...value };
  } catch {
    parsed = {};
  }
  return resultOf({ ok: response.ok, status: response.status, body: parsed });
}

const resultOf = ({ ok, status, body }: Pick<ApiResult, 'ok' | 'status' | 'body'>): ApiResult => ({
  ok,
  status,
  body,
  error: typeof body.error === 'string' && body.error ? body.error : null,
  code: typeof body.code === 'string' ? body.code : null,
});

export function createdFolder(result: ApiResult): string | undefined {
  const { workspace } = result.body;
  return workspace && typeof workspace === 'object' && 'name' in workspace && typeof workspace.name === 'string' ? workspace.name : undefined;
}

function isPerson(value: unknown): value is Person {
  if (!value || typeof value !== 'object') return false;
  const person = { ...value } as Partial<Record<keyof Person, unknown>>;
  return typeof person.id === 'string' && typeof person.name === 'string' && typeof person.displayName === 'string'
    && (person.role === 'admin' || person.role === 'member') && typeof person.hostAccess === 'boolean'
    && typeof person.disabled === 'boolean';
}

function isApiToken(value: unknown): value is ApiToken {
  if (!value || typeof value !== 'object') return false;
  const token = { ...value } as Partial<Record<keyof ApiToken, unknown>>;
  return typeof token.id === 'string' && typeof token.expiresAt === 'number'
    && (token.revokedAt === null || typeof token.revokedAt === 'number')
    && (token.label === undefined || typeof token.label === 'string');
}

function isTeamName(value: unknown): value is TeamName {
  if (!value || typeof value !== 'object') return false;
  const team = { ...value } as Partial<Record<keyof TeamName, unknown>>;
  return typeof team.id === 'string' && typeof team.name === 'string';
}

function isPeopleList(value: Record<string, unknown>): value is Record<string, unknown> & PeopleList {
  return typeof value.revision === 'number' && typeof value.me === 'string'
    && Array.isArray(value.users) && value.users.every(isPerson) && Array.isArray(value.workspaces);
}

export function isTeamRole(value: unknown): value is TeamRole {
  return typeof value === 'string' && (TEAM_ROLES as readonly string[]).includes(value);
}

function isTeamMemberRow(value: unknown): value is TeamMemberRow {
  if (!value || typeof value !== 'object') return false;
  const member = { ...value } as Partial<Record<keyof TeamMemberRow, unknown>>;
  return typeof member.userId === 'string' && typeof member.name === 'string' && typeof member.displayName === 'string'
    && isTeamRole(member.role) && (member.state === 'member' || member.state === 'invited');
}

function isTeamRow(value: unknown): value is TeamRow {
  if (!value || typeof value !== 'object') return false;
  const team = { ...value } as Partial<Record<keyof TeamRow, unknown>>;
  return typeof team.id === 'string' && typeof team.name === 'string' && typeof team.mayManage === 'boolean'
    && (team.myRole === null || isTeamRole(team.myRole))
    && (team.myState === null || team.myState === 'member' || team.myState === 'invited')
    && Array.isArray(team.members) && team.members.every(isTeamMemberRow)
    && Array.isArray(team.workspaces) && team.workspaces.every(name => typeof name === 'string');
}

function isTeamCandidate(value: unknown): value is TeamCandidate {
  if (!value || typeof value !== 'object') return false;
  const person = { ...value } as Partial<Record<keyof TeamCandidate, unknown>>;
  return typeof person.id === 'string' && typeof person.name === 'string' && typeof person.displayName === 'string';
}

function teamsListFrom(value: Record<string, unknown>): TeamsList | null {
  if (!Array.isArray(value.teams) || !Array.isArray(value.people)) return null;
  return { teams: value.teams.filter(isTeamRow), people: value.people.filter(isTeamCandidate) };
}

const refusalOf = ({ error, status, code }: ApiResult) => new RequestError(error ?? `HTTP ${status}`, status, code ?? undefined);

/** The page that has just opened knows who is signed in for a moment. */
const JUST_OPENED_MS = 2_000;

export async function loadAccounts(signal: AbortSignal, isOpening = false): Promise<Loaded> {
  const session = resultOf(await askForSession(isOpening ? JUST_OPENED_MS : 0));
  const nobody = { user: null, tokens: [], people: null, teams: null, loadedAt: Date.now() };
  if (session.code === 'ACCOUNTS_DAMAGED' || session.body.mode === 'damaged') return { mode: 'damaged', ...nobody };
  if (!session.ok) throw refusalOf(session);
  if (session.body.mode !== 'on') return { mode: 'off', ...nobody };
  const user = isPerson(session.body.user) ? session.body.user : null;
  if (!user) return { mode: 'on', ...nobody };
  const [tokens, people, teams] = await Promise.all([
    callApi('/api/accounts/tokens', 'GET', undefined, signal),
    user.role === 'admin' ? callApi('/api/accounts/users', 'GET', undefined, signal) : Promise.resolve(null),
    callApi('/api/accounts/teams', 'GET', undefined, signal),
  ]);
  const problem = [tokens, people, teams].find(result => result !== null && !result.ok);
  const peopleList = people?.ok && isPeopleList(people.body) ? people.body : null;
  return {
    ...nobody,
    mode: 'on',
    user,
    tokens: tokens.ok && Array.isArray(tokens.body.tokens) ? tokens.body.tokens.filter(isApiToken) : [],
    people: peopleList
      ? { ...peopleList, teams: Array.isArray(peopleList.teams) ? peopleList.teams.filter(isTeamName) : [] }
      : null,
    teams: teams.ok ? teamsListFrom(teams.body) : null,
    ...(problem ? { problem: refusalOf(problem) } : {}),
  };
}
