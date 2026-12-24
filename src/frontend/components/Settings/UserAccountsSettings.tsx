'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import Link from 'next/link';
import Trans from '@/frontend/components/shared/Trans';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import {
  PASSWORD_MIN_LENGTH, TEAM_ROLES, type InstallationRole, type TeamMemberState, type TeamRole,
} from '@/shared/types/accounts';

interface Person {
  id: string;
  name: string;
  displayName: string;
  role: InstallationRole;
  hostAccess: boolean;
  disabled: boolean;
}

interface ApiToken {
  id: string;
  label?: string;
  expiresAt: number;
  revokedAt: number | null;
}

interface WorkspaceOwnerRow {
  name: string;
  shownName?: string;
  ownerType: string | null;
  ownerId: string | null;
}

interface TeamName {
  id: string;
  name: string;
  /** The name with what tells it apart from another team of the same name. */
  shownName?: string;
}

interface PeopleList {
  revision: number;
  me: string;
  users: Person[];
  /** Every team, so a workspace can be given to one (#575). */
  teams: TeamName[];
  workspaces: WorkspaceOwnerRow[];
}

interface TeamMemberRow {
  userId: string;
  name: string;
  displayName: string;
  role: TeamRole;
  state: TeamMemberState;
}

interface TeamRow {
  id: string;
  name: string;
  myRole: TeamRole | null;
  myState: TeamMemberState | null;
  mayManage: boolean;
  members: TeamMemberRow[];
  workspaces: string[];
  shownWorkspaces?: string[];
}

interface TeamCandidate {
  id: string;
  name: string;
  displayName: string;
}

interface TeamsList {
  teams: TeamRow[];
  /** People a team owner or admin may add. Empty for everyone else. */
  people: TeamCandidate[];
}

/** A server error text, or `null` when the server gave none and the panel shows its own words. */
type ServerError = string | null;

type Loaded =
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

interface ApiResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
  error: ServerError;
  code: string | null;
}

type Notice = { severity: 'error' | 'success'; text: string };

/** Team roles in plain words (#575), each sentence whole so every language can order it. */
const TEAM_ROLE_WORDS: Readonly<Record<TeamRole, {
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

async function callApi(url: string, method: string, body: unknown, signal: AbortSignal): Promise<ApiResult> {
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
  return {
    ok: response.ok,
    status: response.status,
    body: parsed,
    error: typeof parsed.error === 'string' && parsed.error ? parsed.error : null,
    code: typeof parsed.code === 'string' ? parsed.code : null,
  };
}

function createdFolder(result: ApiResult): string | undefined {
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

function isTeamRole(value: unknown): value is TeamRole {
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

async function loadAccounts(signal: AbortSignal): Promise<Loaded> {
  const session = await callApi('/api/accounts/session', 'GET', undefined, signal);
  const loadedAt = Date.now();
  if (session.code === 'ACCOUNTS_DAMAGED' || session.body.mode === 'damaged') {
    return { kind: 'ready', mode: 'damaged', user: null, tokens: [], people: null, teams: null, loadedAt, problem: null };
  }
  if (!session.ok) return { kind: 'failed', message: session.error };
  if (session.body.mode !== 'on') {
    return { kind: 'ready', mode: 'off', user: null, tokens: [], people: null, teams: null, loadedAt, problem: null };
  }
  const user = isPerson(session.body.user) ? session.body.user : null;
  if (!user) return { kind: 'ready', mode: 'on', user: null, tokens: [], people: null, teams: null, loadedAt, problem: null };
  const [tokens, people, teams] = await Promise.all([
    callApi('/api/accounts/tokens', 'GET', undefined, signal),
    user.role === 'admin' ? callApi('/api/accounts/users', 'GET', undefined, signal) : Promise.resolve(null),
    callApi('/api/accounts/teams', 'GET', undefined, signal),
  ]);
  const problems = [tokens, people, teams].filter((result): result is ApiResult => result !== null && !result.ok);
  const peopleList = people?.ok && isPeopleList(people.body) ? people.body : null;
  return {
    kind: 'ready',
    mode: 'on',
    user,
    tokens: tokens.ok && Array.isArray(tokens.body.tokens) ? tokens.body.tokens.filter(isApiToken) : [],
    people: peopleList
      ? { ...peopleList, teams: Array.isArray(peopleList.teams) ? peopleList.teams.filter(isTeamName) : [] }
      : null,
    teams: teams.ok ? teamsListFrom(teams.body) : null,
    loadedAt,
    problem: problems[0] ? { message: problems[0].error } : null,
  };
}

/** One request at a time per panel, with its own busy flag and message. Requests stop when the panel goes away. */
function useAccountRequest() {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const send = useCallback(async (url: string, method: string, body?: unknown): Promise<ApiResult | null> => {
    if (active.current) return null;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      const result = await callApi(url, method, body, controller.signal);
      if (controller.signal.aborted) return null;
      if (!result.ok) setNotice({ severity: 'error', text: result.error ?? t('settings.users.failed') });
      return result;
    } catch {
      if (!controller.signal.aborted) setNotice({ severity: 'error', text: t('settings.users.unreachable') });
      return null;
    } finally {
      if (active.current === controller) active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }, [t]);

  return { busy, notice, setNotice, send };
}

function NoticeAlert({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return <Alert severity={notice.severity} role={notice.severity === 'error' ? 'alert' : 'status'}>{notice.text}</Alert>;
}

function TurnOnForm({ reloadPage }: { reloadPage: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('owner');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) {
      setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }) });
      return;
    }
    if (password !== repeat) {
      setNotice({ severity: 'error', text: t('settings.users.turnOn.mismatch') });
      return;
    }
    const result = await send('/api/accounts/mode', 'POST', {
      enabled: true,
      name: name.trim(),
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      password,
    });
    if (result?.ok) reloadPage();
  };

  return (
    <Stack spacing={2}>
      <Typography>{t('settings.users.turnOn.intro')}</Typography>
      <Alert severity="warning">{t('settings.users.turnOn.warning')}</Alert>
      <Box component="form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
        <TextField label={t('settings.users.turnOn.name')} value={name} disabled={busy} autoComplete="username"
          helperText={t('settings.users.nameHelp')}
          onChange={event => setName(event.target.value)} />
        <TextField label={t('settings.users.displayName')} value={displayName} disabled={busy}
          helperText={t('settings.users.turnOn.displayNameHelp')}
          onChange={event => setDisplayName(event.target.value)} />
        <TextField label={t('settings.users.password')} type="password" value={password} disabled={busy} autoComplete="new-password"
          helperText={t('settings.users.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
          onChange={event => setPassword(event.target.value)} />
        <TextField label={t('settings.users.turnOn.repeat')} type="password" value={repeat} disabled={busy} autoComplete="new-password"
          onChange={event => setRepeat(event.target.value)} />
        <Box>
          <Button type="submit" variant="contained" disabled={busy}>{t('settings.users.turnOn.submit')}</Button>
        </Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function SignedInPanel({ user }: { user: Person }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const signOut = async () => {
    const result = await send('/api/accounts/session', 'DELETE');
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- a full page load drops everything the signed-out person loaded in this tab
    if (result?.ok) window.location.assign('/owner/login');
  };
  return (
    <Stack spacing={1.5}>
      <Typography>
        <Trans message={user.role === 'admin' ? 'settings.users.signedIn.asAdmin' : 'settings.users.signedIn.as'}
          values={{ name: <strong>{user.displayName}</strong> }} />
      </Typography>
      <Box>
        <Button variant="outlined" disabled={busy} onClick={() => void signOut()}>{t('settings.users.signedIn.signOut')}</Button>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function TokensPanel({ tokens, loadedAt, reload }: { tokens: ApiToken[]; loadedAt: number; reload: () => void }) {
  const { t, formatDate } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [label, setLabel] = useState('');
  const [newToken, setNewToken] = useState<string | null>(null);
  const shown = tokens.filter(token => token.revokedAt === null);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = await send('/api/accounts/tokens', 'POST', label.trim() ? { label: label.trim() } : {});
    if (!result?.ok) return;
    setNewToken(typeof result.body.token === 'string' ? result.body.token : null);
    setLabel('');
    reload();
  };
  const revoke = async (token: ApiToken) => {
    const result = await send('/api/accounts/tokens', 'DELETE', { id: token.id });
    if (!result?.ok) return;
    setNotice({
      severity: 'success',
      text: token.label === undefined
        ? t('settings.users.tokens.revokedUnlabelled')
        : t('settings.users.tokens.revoked', { label: token.label }),
    });
    reload();
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h3">{t('settings.users.tokens.title')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('settings.users.tokens.intro')}</Typography>
      {shown.length === 0
        ? <Typography variant="body2">{t('settings.users.tokens.none')}</Typography>
        : (
          <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {shown.map(token => {
              const date = formatDate(token.expiresAt, { dateStyle: 'medium' });
              return (
                <Box component="li" key={token.id} sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 600 }}>{token.label ?? t('settings.users.tokens.noLabel')}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {token.expiresAt <= loadedAt
                      ? t('settings.users.tokens.expiredOn', { date })
                      : t('settings.users.tokens.expiresOn', { date })}
                  </Typography>
                  <Button size="small" color="error" variant="outlined" disabled={busy}
                    aria-label={token.label === undefined
                      ? t('settings.users.tokens.revokeUnlabelled')
                      : t('settings.users.tokens.revokeLabel', { label: token.label })}
                    onClick={() => void revoke(token)}>
                    {t('settings.users.tokens.revoke')}
                  </Button>
                </Box>
              );
            })}
          </Stack>
        )}
      {newToken && (
        <Alert severity="success" role="status">
          <Stack spacing={1}>
            <span>{t('settings.users.tokens.copyNow')}</span>
            <TextField label={t('settings.users.tokens.newToken')} value={newToken} size="small"
              slotProps={{ htmlInput: { readOnly: true } }} onFocus={event => event.target.select()} />
            <Box><Button size="small" onClick={() => setNewToken(null)}>{t('settings.users.tokens.done')}</Button></Box>
          </Stack>
        </Alert>
      )}
      <Box component="form" onSubmit={create} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <TextField label={t('settings.users.tokens.label')} size="small" value={label} disabled={busy}
          onChange={event => setLabel(event.target.value)} />
        <Button type="submit" variant="outlined" disabled={busy}>{t('settings.users.tokens.create')}</Button>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function PeoplePanel({ people, reload }: { people: PeopleList; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [passwordFor, setPasswordFor] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const change = async (person: Person, patch: Record<string, unknown>, done: string) => {
    const result = await send('/api/accounts/users', 'PATCH', { id: person.id, ...patch, expectedRevision: people.revision });
    if (result?.code === 'ACCOUNTS_CHANGED') {
      setNotice({ severity: 'error', text: t('settings.users.people.changed') });
      reload();
      return false;
    }
    if (!result?.ok) return false;
    setNotice({ severity: 'success', text: done });
    reload();
    return true;
  };
  const savePassword = async (event: FormEvent<HTMLFormElement>, person: Person) => {
    event.preventDefault();
    if (newPassword.length < PASSWORD_MIN_LENGTH) {
      setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }) });
      return;
    }
    if (await change(person, { password: newPassword }, t('settings.users.people.passwordSaved', { name: person.displayName }))) {
      setPasswordFor(null);
      setNewPassword('');
    }
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h3">{t('settings.users.people.title')}</Typography>
      <Alert severity="warning">{t('settings.users.people.hostAccessWarning')}</Alert>
      <TableContainer>
        <Table size="small" aria-label={t('settings.users.people.title')}>
          <TableHead>
            <TableRow>
              <TableCell>{t('settings.users.people.name')}</TableCell>
              <TableCell>{t('settings.users.displayName')}</TableCell>
              <TableCell>{t('settings.users.people.role')}</TableCell>
              <TableCell>{t('settings.users.people.hostAccess')}</TableCell>
              <TableCell>{t('settings.users.people.status')}</TableCell>
              <TableCell>{t('settings.users.people.actions')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {people.users.map(person => (
              <TableRow key={person.id}>
                <TableCell>{person.id === people.me ? t('settings.users.people.you', { name: person.name }) : person.name}</TableCell>
                <TableCell>{person.displayName}</TableCell>
                <TableCell>{t(person.role === 'admin' ? 'settings.users.people.admin' : 'settings.users.people.member')}</TableCell>
                <TableCell>{t(person.hostAccess ? 'settings.users.people.yes' : 'settings.users.people.no')}</TableCell>
                <TableCell>{t(person.disabled ? 'settings.users.people.statusOff' : 'settings.users.people.statusActive')}</TableCell>
                <TableCell>
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    <Button size="small" disabled={busy} onClick={() => void change(person, { disabled: !person.disabled },
                      t(person.disabled ? 'settings.users.people.turnedOn' : 'settings.users.people.turnedOff', { name: person.displayName }))}>
                      {t(person.disabled ? 'settings.users.people.turnOn' : 'settings.users.people.turnOff')}
                    </Button>
                    <Button size="small" disabled={busy} onClick={() => void change(person,
                      { role: person.role === 'admin' ? 'member' : 'admin' },
                      t(person.role === 'admin' ? 'settings.users.people.nowMember' : 'settings.users.people.nowAdmin', { name: person.displayName }))}>
                      {t(person.role === 'admin' ? 'settings.users.people.makeMember' : 'settings.users.people.makeAdmin')}
                    </Button>
                    {person.role === 'member' && (
                      <Button size="small" disabled={busy} color={person.hostAccess ? 'primary' : 'warning'}
                        onClick={() => void change(person, { hostAccess: !person.hostAccess },
                          t(person.hostAccess ? 'settings.users.people.hostAccessRemoved' : 'settings.users.people.hostAccessAllowed',
                            { name: person.displayName }))}>
                        {t(person.hostAccess ? 'settings.users.people.removeHostAccess' : 'settings.users.people.allowHostAccess')}
                      </Button>
                    )}
                    <Button size="small" disabled={busy} onClick={() => { setPasswordFor(person.id); setNewPassword(''); }}>
                      {t('settings.users.people.setPassword')}
                    </Button>
                  </Box>
                  {passwordFor === person.id && (
                    <Box component="form" onSubmit={event => void savePassword(event, person)}
                      sx={{ display: 'flex', gap: 1, mt: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                      <TextField label={t('settings.users.people.newPasswordFor', { name: person.name })} type="password" size="small"
                        autoComplete="new-password" value={newPassword} disabled={busy}
                        helperText={t('settings.users.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
                        onChange={event => setNewPassword(event.target.value)} />
                      <Button type="submit" size="small" variant="contained" disabled={busy}>
                        {t('settings.users.people.savePassword')}
                      </Button>
                      <Button size="small" disabled={busy} onClick={() => { setPasswordFor(null); setNewPassword(''); }}>
                        {t('settings.users.cancel')}
                      </Button>
                    </Box>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function AddPersonForm({ reload }: { reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<InstallationRole>('member');
  const [hostAccess, setHostAccess] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (password.length < PASSWORD_MIN_LENGTH) {
      setNotice({ severity: 'error', text: t('settings.users.passwordTooShort', { min: PASSWORD_MIN_LENGTH }) });
      return;
    }
    const result = await send('/api/accounts/users', 'POST', {
      name: name.trim(),
      ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
      password,
      role,
      hostAccess: role === 'member' && hostAccess,
    });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.add.added', { name: name.trim() }) });
    setName(''); setDisplayName(''); setPassword(''); setRole('member'); setHostAccess(false);
    reload();
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h3">{t('settings.users.add.title')}</Typography>
      <Box component="form" aria-label={t('settings.users.add.title')} onSubmit={submit}
        sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
        <TextField label={t('settings.users.add.name')} value={name} disabled={busy} autoComplete="off"
          helperText={t('settings.users.nameHelp')}
          onChange={event => setName(event.target.value)} />
        <TextField label={t('settings.users.displayName')} value={displayName} disabled={busy}
          helperText={t('settings.users.add.displayNameHelp')}
          onChange={event => setDisplayName(event.target.value)} />
        <TextField label={t('settings.users.password')} type="password" value={password} disabled={busy} autoComplete="new-password"
          helperText={t('settings.users.add.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
          onChange={event => setPassword(event.target.value)} />
        <TextField select label={t('settings.users.people.role')} value={role} disabled={busy} slotProps={{ select: { native: true } }}
          onChange={event => setRole(event.target.value === 'admin' ? 'admin' : 'member')}>
          <option value="member">{t('settings.users.people.member')}</option>
          <option value="admin">{t('settings.users.people.admin')}</option>
        </TextField>
        {role === 'member' && (
          <FormControlLabel
            control={<Checkbox checked={hostAccess} disabled={busy} onChange={event => setHostAccess(event.target.checked)} />}
            label={t('settings.users.add.hostAccess')}
          />
        )}
        <Box>
          <Button type="submit" variant="contained" disabled={busy}>{t('settings.users.add.submit')}</Button>
        </Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

/** `user:<id>` or `team:<id>`, so one list can offer people and teams. */
function ownerKey(ownerType: string | null, ownerId: string | null): string {
  return ownerType && ownerId ? `${ownerType}:${ownerId}` : '';
}

function WorkspaceOwnersPanel({ people, reload }: { people: PeopleList; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const personName = (id: string | null) => {
    const person = people.users.find(candidate => candidate.id === id);
    return person ? `${person.displayName} (${person.name})` : t('settings.users.workspaces.goneUser');
  };
  const teamName = (id: string | null) => {
    const team = people.teams.find(candidate => candidate.id === id);
    return team ? t('settings.users.workspaces.team', { name: team.shownName ?? team.name }) : t('settings.users.workspaces.goneTeam');
  };
  const ownerName = (key: string) => key.startsWith('team:') ? teamName(key.slice(5)) : personName(key.slice(5));
  const ownerText = (workspace: WorkspaceOwnerRow) => workspace.ownerType === 'user'
    ? personName(workspace.ownerId)
    : workspace.ownerType === 'team' ? teamName(workspace.ownerId) : t('settings.users.workspaces.unassigned');
  const chosen = (workspace: WorkspaceOwnerRow) => choice[workspace.name]
    ?? (ownerKey(workspace.ownerType, workspace.ownerId) || (people.users[0] ? `user:${people.users[0].id}` : ''));

  const give = async (workspace: WorkspaceOwnerRow) => {
    const key = chosen(workspace);
    if (!key) return;
    const ownerType = key.startsWith('team:') ? 'team' : 'user';
    const result = await send('/api/accounts/users', 'PUT', { workspace: workspace.name, ownerId: key.slice(5), ownerType });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.workspaces.moved', { workspace: workspace.shownName ?? workspace.name, owner: ownerName(key) }) });
    reload();
  };

  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h3">{t('settings.users.workspaces.title')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('settings.users.workspaces.intro')}</Typography>
      <TableContainer>
        <Table size="small" aria-label={t('settings.users.workspaces.title')}>
          <TableHead>
            <TableRow>
              <TableCell>{t('settings.users.workspaces.workspace')}</TableCell>
              <TableCell>{t('settings.users.workspaces.owner')}</TableCell>
              <TableCell>{t('settings.users.workspaces.giveColumn')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {people.workspaces.map(workspace => (
              <TableRow key={workspace.name}>
                <TableCell>{workspace.shownName ?? workspace.name}</TableCell>
                <TableCell>{ownerText(workspace)}</TableCell>
                <TableCell>
                  <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                    <TextField select size="small" label={t('settings.users.workspaces.newOwner', { workspace: workspace.shownName ?? workspace.name })}
                      value={chosen(workspace)} disabled={busy} slotProps={{ select: { native: true } }}
                      onChange={event => setChoice(current => ({ ...current, [workspace.name]: event.target.value }))}>
                      {people.users.map(person => {
                        const shown = `${person.displayName} (${person.name})`;
                        return (
                          <option key={person.id} value={`user:${person.id}`}>
                            {person.disabled ? t('settings.users.workspaces.personTurnedOff', { person: shown }) : shown}
                          </option>
                        );
                      })}
                      {people.teams.map(team => (
                        <option key={team.id} value={`team:${team.id}`}>
                          {t('settings.users.workspaces.team', { name: team.shownName ?? team.name })}
                        </option>
                      ))}
                    </TextField>
                    <Button size="small" variant="outlined" disabled={busy || !chosen(workspace)}
                      onClick={() => void give(workspace)}>
                      {t('settings.users.workspaces.give')}
                    </Button>
                  </Box>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function RoleOptions() {
  const { t } = useI18n();
  return (
    <>
      {TEAM_ROLES.map(role => <option key={role} value={role}>{t(TEAM_ROLE_WORDS[role].option)}</option>)}
    </>
  );
}

/** One invitation the signed-in person has not answered yet. */
function InvitationNotice({ team, reload }: { team: TeamRow; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const answer = async (value: 'accept' | 'decline') => {
    const result = await send('/api/accounts/teams', 'PATCH', { teamId: team.id, answer: value });
    if (result?.ok) reload();
  };
  const role = team.myRole ?? 'member';
  return (
    <Stack spacing={1}>
      <Alert severity="info">
        <Stack spacing={1}>
          <span>
            <Trans message={TEAM_ROLE_WORDS[role].invited} values={{ team: <strong>{team.name}</strong> }} />
          </span>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button size="small" variant="contained" disabled={busy}
              aria-label={t('settings.users.invitation.acceptLabel', { team: team.name })}
              onClick={() => void answer('accept')}>
              {t('settings.users.invitation.accept')}
            </Button>
            <Button size="small" disabled={busy}
              aria-label={t('settings.users.invitation.declineLabel', { team: team.name })}
              onClick={() => void answer('decline')}>
              {t('settings.users.invitation.decline')}
            </Button>
          </Box>
        </Stack>
      </Alert>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function openWorkspace(name: string) {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- switching workspaces needs a full page load, like the workspace tabs do
  window.location.assign(`/?workspace=${encodeURIComponent(name)}`);
}

interface TeamCardProps {
  team: TeamRow;
  people: TeamCandidate[];
  isAdmin: boolean;
  reload: () => void;
  announce: (notice: Notice) => void;
}

/** One team: its members, its workspaces and, for its owners and admins, the controls to change it. */
function TeamCard({ team, people, isAdmin, reload, announce }: TeamCardProps) {
  const { t, formatList } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [personId, setPersonId] = useState('');
  const [role, setRole] = useState<TeamRole>('member');
  const [how, setHow] = useState<'add' | 'invite'>('add');
  const [newName, setNewName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [madeWorkspace, setMadeWorkspace] = useState<{ folder: string; title: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const candidates = people.filter(person => !team.members.some(member => member.userId === person.id));
  const chosenPerson = candidates.some(person => person.id === personId) ? personId : candidates[0]?.id ?? '';

  /** Send one change; on success show `done` and load the teams again. */
  const run = async (url: string, method: string, body: unknown, done: string): Promise<ApiResult | null> => {
    const result = await send(url, method, body);
    if (result?.code === 'ACCOUNTS_CHANGED') {
      setNotice({ severity: 'error', text: t('settings.users.team.changed') });
      reload();
      return null;
    }
    if (!result?.ok) return null;
    setNotice({ severity: 'success', text: done });
    reload();
    return result;
  };
  const changeMember = (userId: string, change: Record<string, unknown>, done: string) =>
    run('/api/accounts/teams', 'PATCH', { teamId: team.id, member: { userId, ...change } }, done);

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const person = candidates.find(candidate => candidate.id === chosenPerson);
    if (!person) return;
    const invite = how === 'invite';
    if (await changeMember(person.id, { role, ...(invite ? { invite: true } : {}) },
      invite
        ? t('settings.users.team.invitedDone', { name: person.displayName })
        : t('settings.users.team.addedDone', { name: person.displayName, team: team.name }))) {
      setPersonId('');
      setRole('member');
      setHow('add');
    }
  };
  const rename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!newName.trim()) return;
    if (await run('/api/accounts/teams', 'PATCH', { teamId: team.id, name: newName.trim() },
      t('settings.users.team.renamed', { name: newName.trim() }))) {
      setNewName('');
    }
  };
  const makeWorkspace = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = workspaceName.trim();
    if (!name) return;
    const made = await run('/api/workspaces', 'POST', { name, teamId: team.id },
      t('settings.users.team.workspaceMade', { workspace: name, team: team.name }));
    if (made) {
      setWorkspaceName('');
      setMadeWorkspace({ folder: createdFolder(made) ?? name, title: name });
    }
  };
  const remove = async () => {
    const result = await send('/api/accounts/teams', 'DELETE', { teamId: team.id });
    if (!result?.ok) return;
    announce({ severity: 'success', text: t('settings.users.team.deleted', { team: team.name }) });
    reload();
  };

  return (
    <Box component="section" aria-label={t('settings.users.team.region', { team: team.name })}
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }}>
      <Stack spacing={1.5}>
        <Typography variant="subtitle1" component="h4" sx={{ fontWeight: 600 }}>{team.name}</Typography>
        <Typography variant="body2">
          {team.myRole ? t(TEAM_ROLE_WORDS[team.myRole].yours) : t('settings.users.team.notMember')}
        </Typography>
        <Typography variant="body2">
          {team.workspaces.length > 0
            ? t('settings.users.team.workspaces', { list: formatList(team.shownWorkspaces ?? team.workspaces) })
            : t('settings.users.team.noWorkspace')}
        </Typography>
        <TableContainer>
          <Table size="small" aria-label={t('settings.users.team.members', { team: team.name })}>
            <TableHead>
              <TableRow>
                <TableCell>{t('settings.users.people.name')}</TableCell>
                <TableCell>{t('settings.users.people.role')}</TableCell>
                <TableCell>{t('settings.users.people.status')}</TableCell>
                {team.mayManage && <TableCell>{t('settings.users.people.actions')}</TableCell>}
              </TableRow>
            </TableHead>
            <TableBody>
              {team.members.length === 0 && (
                <TableRow>
                  <TableCell colSpan={team.mayManage ? 4 : 3}>{t('settings.users.team.empty')}</TableCell>
                </TableRow>
              )}
              {team.members.map(member => (
                <TableRow key={member.userId}>
                  <TableCell>{member.displayName} ({member.name})</TableCell>
                  <TableCell>
                    {team.mayManage
                      ? (
                        <TextField select size="small" label={t('settings.users.team.roleOf', { name: member.name, team: team.name })}
                          value={member.role} disabled={busy} slotProps={{ select: { native: true } }}
                          onChange={event => {
                            const next = event.target.value;
                            if (isTeamRole(next) && next !== member.role) {
                              void changeMember(member.userId, { role: next },
                                t(TEAM_ROLE_WORDS[next].now, { name: member.displayName, team: team.name }));
                            }
                          }}>
                          <RoleOptions />
                        </TextField>
                      )
                      : t(TEAM_ROLE_WORDS[member.role].label)}
                  </TableCell>
                  <TableCell>{t(member.state === 'invited' ? 'settings.users.team.invited' : 'settings.users.team.inTeam')}</TableCell>
                  {team.mayManage && (
                    <TableCell>
                      {removing === member.userId
                        ? (
                          <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                            <Typography variant="body2">
                              {t('settings.users.team.removeQuestion', { name: member.displayName, team: team.name })}
                            </Typography>
                            <Button size="small" color="error" variant="contained" disabled={busy}
                              onClick={() => {
                                setRemoving(null);
                                void changeMember(member.userId, { remove: true },
                                  t('settings.users.team.removed', { name: member.displayName, team: team.name }));
                              }}>
                              {t('settings.users.team.yesRemove')}
                            </Button>
                            <Button size="small" disabled={busy} onClick={() => setRemoving(null)}>{t('settings.users.cancel')}</Button>
                          </Box>
                        )
                        : (
                          <Button size="small" color="error" disabled={busy}
                            aria-label={t('settings.users.team.removeLabel', { name: member.name, team: team.name })}
                            onClick={() => setRemoving(member.userId)}>
                            {t('settings.users.team.remove')}
                          </Button>
                        )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {team.mayManage && (
          <>
            {candidates.length > 0
              ? (
                <Box component="form" onSubmit={add} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <TextField select size="small" label={t('settings.users.team.personToAdd', { team: team.name })}
                    value={chosenPerson} disabled={busy}
                    slotProps={{ select: { native: true } }} onChange={event => setPersonId(event.target.value)}>
                    {candidates.map(person => (
                      <option key={person.id} value={person.id}>{person.displayName} ({person.name})</option>
                    ))}
                  </TextField>
                  <TextField select size="small" label={t('settings.users.team.roleIn', { team: team.name })} value={role}
                    disabled={busy} slotProps={{ select: { native: true } }}
                    onChange={event => { if (isTeamRole(event.target.value)) setRole(event.target.value); }}>
                    <RoleOptions />
                  </TextField>
                  <TextField select size="small" label={t('settings.users.team.howToAdd', { team: team.name })} value={how}
                    disabled={busy} slotProps={{ select: { native: true } }}
                    onChange={event => setHow(event.target.value === 'invite' ? 'invite' : 'add')}>
                    <option value="add">{t('settings.users.team.addNow')}</option>
                    <option value="invite">{t('settings.users.team.invite')}</option>
                  </TextField>
                  <Button type="submit" variant="outlined" disabled={busy || !chosenPerson}>{t('settings.users.team.addSubmit')}</Button>
                </Box>
              )
              : <Typography variant="body2">{t('settings.users.team.everyoneIn')}</Typography>}
            <Box component="form" onSubmit={makeWorkspace} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <TextField size="small" label={t('settings.users.team.newWorkspace', { team: team.name })} value={workspaceName}
                disabled={busy} helperText={t('settings.users.team.workspaceHelp')}
                onChange={event => setWorkspaceName(event.target.value)} />
              <Button type="submit" variant="outlined" disabled={busy || !workspaceName.trim()}>
                {t('settings.users.team.makeWorkspace')}
              </Button>
            </Box>
            {madeWorkspace && (
              <Box>
                <Button size="small" onClick={() => openWorkspace(madeWorkspace.folder)}>
                  {t('settings.users.team.open', { workspace: madeWorkspace.title })}
                </Button>
              </Box>
            )}
            <Box component="form" onSubmit={rename} sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <TextField size="small" label={t('settings.users.team.newName', { team: team.name })} value={newName} disabled={busy}
                onChange={event => setNewName(event.target.value)} />
              <Button type="submit" variant="outlined" disabled={busy || !newName.trim()}>{t('settings.users.team.rename')}</Button>
            </Box>
          </>
        )}
        {isAdmin && (deleting
          ? (
            <Alert severity="warning">
              <Stack spacing={1}>
                <span>{t('settings.users.team.deleteConfirm', { team: team.name })}</span>
                <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  <Button color="error" variant="contained" disabled={busy}
                    onClick={() => { setDeleting(false); void remove(); }}>
                    {t('settings.users.team.yesDelete')}
                  </Button>
                  <Button disabled={busy} onClick={() => setDeleting(false)}>{t('settings.users.cancel')}</Button>
                </Box>
              </Stack>
            </Alert>
          )
          : (
            <Box>
              <Button size="small" color="error" variant="outlined" disabled={busy}
                aria-label={t('settings.users.team.deleteLabel', { team: team.name })} onClick={() => setDeleting(true)}>
                {t('settings.users.team.delete')}
              </Button>
            </Box>
          ))}
        <NoticeAlert notice={notice} />
      </Stack>
    </Box>
  );
}

/** Admins make teams; the first owner is optional because an admin can manage any team. */
function MakeTeamForm({ people, reload }: { people: TeamCandidate[]; reload: () => void }) {
  const { t } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [name, setName] = useState('');
  const [ownerId, setOwnerId] = useState('');
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const teamName = name.trim();
    if (!teamName) {
      setNotice({ severity: 'error', text: t('settings.users.makeTeam.nameRequired') });
      return;
    }
    const result = await send('/api/accounts/teams', 'POST', { name: teamName, ...(ownerId ? { ownerUserId: ownerId } : {}) });
    if (!result?.ok) return;
    setNotice({ severity: 'success', text: t('settings.users.makeTeam.made', { team: teamName }) });
    setName('');
    setOwnerId('');
    reload();
  };
  return (
    <Stack spacing={1.5}>
      <Typography variant="subtitle1" component="h4" sx={{ fontWeight: 600 }}>{t('settings.users.makeTeam.title')}</Typography>
      <Box component="form" onSubmit={submit} sx={{ display: 'flex', flexDirection: 'column', gap: 2, maxWidth: 480 }}>
        <TextField label={t('settings.users.makeTeam.name')} value={name} disabled={busy} onChange={event => setName(event.target.value)} />
        <TextField select label={t('settings.users.makeTeam.firstOwner')} value={ownerId} disabled={busy}
          helperText={t('settings.users.makeTeam.firstOwnerHelp')}
          slotProps={{ select: { native: true } }} onChange={event => setOwnerId(event.target.value)}>
          <option value="">{t('settings.users.makeTeam.nobody')}</option>
          {people.map(person => <option key={person.id} value={person.id}>{person.displayName} ({person.name})</option>)}
        </TextField>
        <Box>
          <Button type="submit" variant="contained" disabled={busy}>{t('settings.users.makeTeam.submit')}</Button>
        </Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

/**
 * Teams (#575): every signed-in person sees their teams and invitations. Team
 * owners and admins change members, roles, names and team workspaces; admins
 * make and delete teams.
 */
function TeamsPanel({ teams, isAdmin, reload }: { teams: TeamsList; isAdmin: boolean; reload: () => void }) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<Notice | null>(null);
  const invitations = teams.teams.filter(team => team.myState === 'invited');
  const shown = teams.teams.filter(team => team.myState === 'member' || (isAdmin && team.myState === null));
  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h3">{t('settings.users.teams.title')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('settings.users.teams.intro')}</Typography>
      {invitations.map(team => <InvitationNotice key={team.id} team={team} reload={reload} />)}
      {shown.length === 0 && (
        <Typography variant="body2">
          {t(isAdmin ? 'settings.users.teams.none' : 'settings.users.teams.notInTeam')}
        </Typography>
      )}
      {shown.map(team => (
        <TeamCard key={team.id} team={team} people={teams.people} isAdmin={isAdmin} reload={reload} announce={setNotice} />
      ))}
      <NoticeAlert notice={notice} />
      {isAdmin && <MakeTeamForm people={teams.people} reload={reload} />}
    </Stack>
  );
}

function TurnOffPanel({ reloadPage }: { reloadPage: () => void }) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [confirming, setConfirming] = useState(false);
  const turnOff = async () => {
    const result = await send('/api/accounts/mode', 'POST', { enabled: false });
    if (result?.ok) reloadPage();
  };
  return (
    <Stack spacing={1.5}>
      <Typography variant="h6" component="h3">{t('settings.users.turnOff.title')}</Typography>
      {confirming
        ? (
          <Alert severity="warning">
            <Stack spacing={1}>
              <span>{t('settings.users.turnOff.confirm')}</span>
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button color="warning" variant="contained" disabled={busy} onClick={() => void turnOff()}>
                  {t('settings.users.turnOff.yes')}
                </Button>
                <Button disabled={busy} onClick={() => setConfirming(false)}>{t('settings.users.cancel')}</Button>
              </Box>
            </Stack>
          </Alert>
        )
        : (
          <Box>
            <Button color="warning" variant="outlined" onClick={() => setConfirming(true)}>
              {t('settings.users.turnOff.open')}
            </Button>
          </Box>
        )}
      <NoticeAlert notice={notice} />
    </Stack>
  );
}

function reloadWholePage() {
  window.location.reload();
}

/**
 * Settings → Users and sign-in: turn multi-user mode on, manage people,
 * workspace owners and API tokens (#574), and teams (#575). Turning the mode on or off reloads
 * the page so every part of the app checks sign-in again.
 */
export default function UserAccountsSettings({ reloadPage = reloadWholePage }: { reloadPage?: () => void }) {
  const { t } = useI18n();
  const [reloadKey, setReloadKey] = useState(0);
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const reload = useCallback(() => setReloadKey(key => key + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    loadAccounts(controller.signal)
      .then(result => { if (!controller.signal.aborted) setLoaded(result); })
      .catch(() => { if (!controller.signal.aborted) setLoaded({ kind: 'unreachable' }); });
    return () => controller.abort();
  }, [reloadKey]);

  if (loaded.kind === 'loading') return <Typography role="status">{t('settings.users.loading')}</Typography>;
  if (loaded.kind === 'failed' || loaded.kind === 'unreachable') {
    return (
      <Stack spacing={1.5}>
        <Alert severity="error">
          {loaded.kind === 'unreachable' ? t('settings.users.unreachable') : loaded.message ?? t('settings.users.failed')}
        </Alert>
        <Box><Button variant="outlined" onClick={reload}>{t('settings.users.tryAgain')}</Button></Box>
      </Stack>
    );
  }
  if (loaded.mode === 'damaged') return <Alert severity="error">{t('settings.users.damaged')}</Alert>;
  if (loaded.mode === 'off') return <TurnOnForm reloadPage={reloadPage} />;
  if (!loaded.user) {
    return (
      <Alert severity="info">
        <Trans message="settings.users.signInToManage"
          values={{ signIn: <Link href="/owner/login?returnTo=%2Fsettings">{t('settings.users.signInLink')}</Link> }} />
      </Alert>
    );
  }
  return (
    <Stack spacing={4}>
      <SignedInPanel user={loaded.user} />
      {loaded.problem && <Alert severity="error">{loaded.problem.message ?? t('settings.users.failed')}</Alert>}
      <TokensPanel tokens={loaded.tokens} loadedAt={loaded.loadedAt} reload={reload} />
      {loaded.teams && <TeamsPanel teams={loaded.teams} isAdmin={loaded.user.role === 'admin'} reload={reload} />}
      {loaded.people && (
        <>
          <PeoplePanel people={loaded.people} reload={reload} />
          <AddPersonForm reload={reload} />
          <WorkspaceOwnersPanel people={loaded.people} reload={reload} />
          <TurnOffPanel reloadPage={reloadPage} />
        </>
      )}
    </Stack>
  );
}
