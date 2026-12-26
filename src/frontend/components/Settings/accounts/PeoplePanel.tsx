'use client';

import { useState } from 'react';
import AddRounded from '@mui/icons-material/AddRounded';
import { Box, Stack, Typography } from '@mui/material';
import { Face, ItemRow, LongList, MoreMenu, QuietButton, SearchField, Sheet, StatusLabel, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import { useSearchOf } from '@/frontend/hooks/useSearchOf';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { matcherOf } from '../searching';
import AddPerson from './AddPerson';
import { RemovePerson, RenamePerson, SetPassword, type PersonQuestionProps } from './PersonQuestions';
import type { PeopleList, Person, TeamRow } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';
import WaitingAutomations from './WaitingAutomations';

/** So many are found without a search. */
const SEEN_AT_ONCE = 8;

type QuestionAbout = { person: Person; Ask: (props: PersonQuestionProps) => React.JSX.Element };

export default function PeoplePanel({ people, teams, reload }: { people: PeopleList; teams: readonly TeamRow[]; reload: () => void }) {
  const { t, tp, formatList, locale } = useI18n();
  const shownWorkspace = useShownWorkspaceName();
  const { notice, setNotice, send } = useAccountRequest();
  const [isAdding, setIsAdding] = useState(false);
  const [question, setQuestion] = useState<QuestionAbout>();
  const [removed, setRemoved] = useState<Person>();
  const [search, setSearch] = useStateFromProp(useSearchOf('/settings').get('person') ?? '');
  const isOnlyAdmin = ({ id }: Person) => people.users.every(({ role, disabled, ...other }) => role !== 'admin' || disabled || other.id === id);

  const say = (text: string) => {
    setIsAdding(false);
    setQuestion(undefined);
    setNotice({ severity: 'success', text });
    reload();
  };
  const answered = (text: string) => {
    if (question?.Ask === RemovePerson) setRemoved(question.person);
    say(text);
  };
  const change = async (person: Person, patch: Record<string, unknown>, done: string) => {
    const result = await send('/api/accounts/users', 'PATCH', { id: person.id, ...patch, expectedRevision: people.revision });
    if (result?.ok) say(done);
    else if (result?.code === 'ACCOUNTS_CHANGED') {
      setNotice({ severity: 'error', text: t('settings.users.people.changed') });
      reload();
    }
  };

  const whereabouts = (person: Person) => {
    const teamsWhere = (state: string) => formatList(teams.filter(({ members }) => members.some(member => member.userId === person.id && member.state === state)).map(({ name }) => name));
    const own = people.workspaces.filter(({ ownerType, ownerId }) => ownerType === 'user' && ownerId === person.id)
      .map(workspace => shownWorkspace(workspace.shownName ?? workspace.name));
    const [inTeams, invitedTo] = [teamsWhere('member'), teamsWhere('invited')];
    return [
      t(person.role === 'admin' ? 'settings.users.people.admin' : 'settings.users.people.member'),
      inTeams && t('people.row.inTeams', { teams: inTeams }),
      invitedTo && t('people.row.invitedTo', { teams: invitedTo }),
      own.length > 0 && tp('people.row.own', own.length, { names: formatList(own) }),
      person.role === 'member' && person.hostAccess && t('people.row.computer'),
    ].filter(Boolean).join(' · ');
  };

  const actionsFor = (person: Person): MoreMenuItem[] => {
    const { displayName: name } = person;
    const ask = (Ask: QuestionAbout['Ask']) => () => setQuestion({ person, Ask });
    const isMe = person.id === people.me;
    return [
      { key: 'rename', label: t('people.rename.action'), onSelect: ask(RenamePerson) },
      ...(isMe ? [] : [{ key: 'password', label: t('people.password.set'), onSelect: ask(SetPassword) }]),
      ...(person.disabled || isOnlyAdmin(person) ? [] : [person.role === 'admin'
        ? { key: 'role', label: t('settings.users.people.makeMember'), onSelect: () => void change(person, { role: 'member' }, t('settings.users.people.nowMember', { name })) }
        : { key: 'role', label: t('settings.users.people.makeAdmin'), onSelect: () => void change(person, { role: 'admin' }, t('settings.users.people.nowAdmin', { name })) }]),
      ...(person.disabled || person.role === 'admin' ? [] : [person.hostAccess
        ? { key: 'computer', label: t('settings.users.people.removeHostAccess'), onSelect: () => void change(person, { hostAccess: false }, t('settings.users.people.hostAccessRemoved', { name })) }
        : { key: 'computer', label: t('settings.users.people.allowHostAccess'), onSelect: () => void change(person, { hostAccess: true }, t('settings.users.people.hostAccessAllowed', { name })) }]),
      ...(isMe ? [] : [person.disabled
        ? { key: 'off', label: t('settings.users.people.turnOn'), onSelect: () => void change(person, { disabled: false }, t('settings.users.people.turnedOn', { name })) }
        : { key: 'off', label: t('settings.users.people.turnOff'), onSelect: () => void change(person, { disabled: true }, t('settings.users.people.turnedOff', { name })) },
      { key: 'remove', label: t('people.remove.action'), onSelect: ask(RemovePerson) }]),
    ];
  };

  const isSought = matcherOf(search);
  const shown = people.users.filter(person => isSought(`${person.displayName} ${person.name} ${whereabouts(person)}`))
    .toSorted((one, other) => one.displayName.localeCompare(other.displayName, locale));

  return (
    <Stack spacing={1}>
      <Typography variant="h3" component="h3">{t('settings.users.people.title')}</Typography>
      <Box><QuietButton startIcon={<AddRounded />} onClick={() => setIsAdding(true)} sx={{ ml: -1 }}>{t('settings.users.add.title')}</QuietButton></Box>
      {(search || people.users.length > SEEN_AT_ONCE) && <SearchField search={search} found={shown.length} onSearch={setSearch} sx={{ maxWidth: 480 }} />}
      {shown.length === 0 && <Typography color="textSecondary">{t('ui.list.nothingFound')}</Typography>}
      <LongList items={shown} itemKey={({ id }) => id} label={t('settings.users.people.title')}>
        {person => (<>
          <ItemRow
            leading={<Face name={person.displayName} size={32} />}
            primary={person.id === people.me ? t('settings.users.people.you', { name: person.displayName }) : person.displayName}
            secondary={whereabouts(person)}
            state={person.disabled && <StatusLabel state="paused" label={t('settings.users.people.statusOff')} />}
            trailing={<MoreMenu label={t('people.row.more', { name: person.displayName })} items={actionsFor(person)} />}
          />
          {person.disabled && <WaitingAutomations person={{ id: person.id, name: person.displayName }} />}
        </>)}
      </LongList>
      {removed && <WaitingAutomations key={removed.id} person={{ id: removed.id, name: removed.displayName }} />}
      <NoticeAlert notice={notice} onClose={() => setNotice(null)} />
      <Sheet open={isAdding} title={t('settings.users.add.title')} onClose={() => setIsAdding(false)}>
        <AddPerson teams={people.teams} takenNames={people.users.map(({ name }) => name)} onAdded={say} />
      </Sheet>
      {question && <question.Ask person={question.person} people={people} onDone={answered} onClose={() => setQuestion(undefined)} />}
    </Stack>
  );
}
