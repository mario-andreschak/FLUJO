'use client';

import { useState } from 'react';
import AddRounded from '@mui/icons-material/AddRounded';
import { Box, Stack, Typography } from '@mui/material';
import { Face, ItemRow, LongList, MoreMenu, QuietButton, StatusLabel, UndoToast, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { TEAM_ROLES } from '@/shared/types/accountRules';
import { AddToTeam, DeleteTeam, MakeTeamWorkspace, RenameTeam } from './TeamQuestions';
import { TEAM_ROLE_WORDS, type TeamCandidate, type TeamMemberRow, type TeamRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';
import WaitingAutomations from './WaitingAutomations';

function openWorkspace(name: string) {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- switching workspaces needs a full page load, like the workspace tabs do
  window.location.assign(`/?workspace=${encodeURIComponent(name)}`);
}

interface TeamCardProps {
  team: TeamRow;
  me: string;
  people: TeamCandidate[];
  isAdmin: boolean;
  reload: () => void;
  onDeleted: () => void;
}

/** One team: its people, its workspaces and, for its owners and admins, the ways to change it. */
export default function TeamCard({ team, me, people, isAdmin, reload, onDeleted }: TeamCardProps) {
  const { t, formatList } = useI18n();
  const shownWorkspace = useShownWorkspaceName();
  const { notice, setNotice, send } = useAccountRequest();
  const [asked, setAsked] = useState<'add' | 'rename' | 'workspace' | 'delete'>();
  const [madeWorkspace, setMadeWorkspace] = useState<{ folder: string; title: string }>();
  const [removed, setRemoved] = useState<TeamMemberRow>();
  const candidates = people.filter(person => !team.members.some(member => member.userId === person.id));
  const close = () => setAsked(undefined);
  const say = (text: string) => {
    close();
    setNotice({ severity: 'success', text });
    reload();
  };

  const changeMember = async (userId: string, change: Record<string, unknown>) => {
    const result = await send('/api/accounts/teams', 'PATCH', { teamId: team.id, member: { userId, ...change } });
    if (result?.code === 'ACCOUNTS_CHANGED') {
      setNotice({ severity: 'error', text: t('settings.users.team.changed') });
      reload();
    }
    return result?.ok === true;
  };
  const remove = async (member: TeamMemberRow) => {
    if (!await changeMember(member.userId, { remove: true })) return;
    setRemoved(member);
    reload();
  };
  const bringBack = async ({ userId, role, state, displayName: name }: TeamMemberRow) => {
    if (!await changeMember(userId, { role, ...(state === 'invited' ? { invite: true } : {}) })) return;
    setRemoved(undefined);
    say(t('settings.users.team.addedDone', { name, team: team.name }));
  };
  const actionsFor = (member: TeamMemberRow): MoreMenuItem[] => [
    ...TEAM_ROLES.filter(role => role !== member.role).map(role => ({
      key: role,
      label: t('people.team.role', { role: t(TEAM_ROLE_WORDS[role].label) }),
      onSelect: () => void changeMember(member.userId, { role }).then(isDone => {
        if (isDone) say(t(TEAM_ROLE_WORDS[role].now, { name: member.displayName, team: team.name }));
      }),
    })),
    { key: 'remove', label: t('settings.users.team.remove'), onSelect: () => void remove(member) },
  ];
  const teamActions: MoreMenuItem[] = [
    ...(team.mayManage ? [
      { key: 'rename', label: t('people.team.rename'), onSelect: () => setAsked('rename') },
      { key: 'workspace', label: t('people.team.newWorkspace'), onSelect: () => setAsked('workspace') },
    ] : []),
    ...(isAdmin ? [{ key: 'delete', label: t('people.team.delete'), onSelect: () => setAsked('delete') }] : []),
  ];

  return (
    <Stack component="section" spacing={1} aria-label={t('settings.users.team.region', { team: team.name })}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography variant="h4" component="h4" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{team.name}</Typography>
        {teamActions.length > 0 && <MoreMenu label={t('people.team.more', { team: team.name })} items={teamActions} />}
      </Box>
      <Typography variant="body2" color="textSecondary">
        {t(team.myRole ? TEAM_ROLE_WORDS[team.myRole].yours : 'settings.users.team.notMember')}
        {' '}
        {team.workspaces.length > 0
          ? t('settings.users.team.workspaces', { list: formatList((team.shownWorkspaces ?? team.workspaces).map(shownWorkspace)) })
          : t('settings.users.team.noWorkspace')}
      </Typography>
      {team.members.length === 0
        ? <Typography variant="body2">{t('settings.users.team.empty')}</Typography>
        : (
          <LongList items={team.members} itemKey={({ userId }) => userId} label={t('settings.users.team.members', { team: team.name })}>
            {member => (
              <ItemRow
                leading={<Face name={member.displayName} size={32} />}
                primary={member.userId === me ? t('settings.users.people.you', { name: member.displayName }) : member.displayName}
                secondary={t(TEAM_ROLE_WORDS[member.role].label)}
                state={member.state === 'invited' && <StatusLabel state="paused" label={t('settings.users.team.invited')} />}
                trailing={team.mayManage && <MoreMenu label={t('people.row.more', { name: member.displayName })} items={actionsFor(member)} />}
              />
            )}
          </LongList>
        )}
      {team.mayManage && (candidates.length > 0
        ? <Box><QuietButton startIcon={<AddRounded />} onClick={() => setAsked('add')} sx={{ ml: -1 }}>{t('people.team.add')}</QuietButton></Box>
        : <Typography variant="body2" color="textSecondary">{t('settings.users.team.everyoneIn')}</Typography>)}
      {madeWorkspace && (
        <Box>
          <QuietButton onClick={() => openWorkspace(madeWorkspace.folder)} sx={{ ml: -1 }}>
            {t('settings.users.team.open', { workspace: madeWorkspace.title })}
          </QuietButton>
        </Box>
      )}
      <NoticeAlert notice={notice} onClose={() => setNotice(null)} />
      {asked === 'add' && <AddToTeam team={team} candidates={candidates} onDone={say} onClose={close} />}
      {asked === 'rename' && <RenameTeam team={team} onDone={say} onClose={close} />}
      {asked === 'workspace' && (
        <MakeTeamWorkspace team={team} onClose={close} onMade={made => {
          setMadeWorkspace(made);
          say(t('settings.users.team.workspaceMade', { workspace: made.title, team: team.name }));
        }} />
      )}
      {asked === 'delete' && <DeleteTeam team={team} me={me} people={people} onDeleted={onDeleted} onClose={close} />}
      {removed && <WaitingAutomations key={removed.userId} person={{ id: removed.userId, name: removed.displayName }} />}
      <UndoToast
        items={removed ? [{
          id: removed.userId,
          name: removed.displayName,
          message: t('settings.users.team.removed', { team: team.name }),
          onUndo: () => void bringBack(removed),
        }] : []}
        onDismiss={() => setRemoved(undefined)}
      />
    </Stack>
  );
}
