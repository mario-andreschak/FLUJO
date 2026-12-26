import type { TranslationKey } from '@/frontend/i18n';
import type { InstallationRole, TeamMemberState, TeamRole } from '@/shared/types/accounts';

export interface Person {
  id: string;
  name: string;
  displayName: string;
  role: InstallationRole;
  hostAccess: boolean;
  disabled: boolean;
}

export interface ApiToken {
  id: string;
  label?: string;
  expiresAt: number;
  revokedAt: number | null;
}

export interface WorkspaceOwnerRow {
  name: string;
  shownName?: string;
  ownerType: string | null;
  ownerId: string | null;
}

export interface TeamName {
  id: string;
  name: string;
  /** The name with what tells it apart from another team of the same name. */
  shownName?: string;
}

export interface PeopleList {
  revision: number;
  me: string;
  users: Person[];
  /** Every team, so a workspace can be given to one (#575). */
  teams: TeamName[];
  workspaces: WorkspaceOwnerRow[];
}

export interface TeamMemberRow {
  userId: string;
  name: string;
  displayName: string;
  role: TeamRole;
  state: TeamMemberState;
}

export interface TeamRow {
  id: string;
  name: string;
  myRole: TeamRole | null;
  myState: TeamMemberState | null;
  mayManage: boolean;
  members: TeamMemberRow[];
  workspaces: string[];
  shownWorkspaces?: string[];
}

export interface TeamCandidate {
  id: string;
  name: string;
  displayName: string;
}

export interface TeamsList {
  teams: TeamRow[];
  /** People a team owner or admin may add. Empty for everyone else. */
  people: TeamCandidate[];
}

/** A server error text, or `null` when the server gave none and the panel shows its own words. */
export type ServerError = string | null;

export type Loaded =
  | { kind: 'loading' }
  | { kind: 'unreachable' }
  | { kind: 'failed'; message: ServerError }
  | {
    kind: 'ready';
    mode: 'off' | 'on' | 'damaged';
    user: Person | null;
    tokens: ApiToken[];
    people: PeopleList | null;
    teams: TeamsList | null;
    loadedAt: number;
    problem: { message: ServerError } | null;
  };

export interface ApiResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
  error: ServerError;
  code: string | null;
}

export type Notice = { severity: 'error' | 'success'; text: string; reason?: string | null };

/** Team roles in plain words (#575), each sentence whole so every language can order it. */
export const TEAM_ROLE_WORDS: Readonly<Record<TeamRole, {
  label: TranslationKey; option: TranslationKey; yours: TranslationKey; invited: TranslationKey; now: TranslationKey;
}>> = {
  owner: {
    label: 'settings.users.teamRole.owner',
    option: 'settings.users.teamRole.ownerOption',
    yours: 'settings.users.teamRole.yourOwner',
    invited: 'settings.users.teamRole.inviteOwner',
    now: 'settings.users.teamRole.nowOwner',
  },
  member: {
    label: 'settings.users.teamRole.member',
    option: 'settings.users.teamRole.memberOption',
    yours: 'settings.users.teamRole.yourMember',
    invited: 'settings.users.teamRole.inviteMember',
    now: 'settings.users.teamRole.nowMember',
  },
  viewer: {
    label: 'settings.users.teamRole.viewer',
    option: 'settings.users.teamRole.viewerOption',
    yours: 'settings.users.teamRole.yourViewer',
    invited: 'settings.users.teamRole.inviteViewer',
    now: 'settings.users.teamRole.nowViewer',
  },
};
