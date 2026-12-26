'use client';

import { useState } from 'react';
import { FormControlLabel, FormLabel, Radio, RadioGroup, Stack } from '@mui/material';
import { Field, Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useShownWorkspaceName } from '@/frontend/hooks/useWorkspaceNames';
import { PASSWORD_MIN_LENGTH } from '@/shared/types/accountRules';
import type { PeopleList, Person } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

const USERS = '/api/accounts/users';

export interface PersonQuestionProps {
  person: Person;
  people: PeopleList;
  onDone: (said: string) => void;
  onClose: () => void;
}

export function RenamePerson({ person, onDone, onClose }: PersonQuestionProps) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [displayName, setDisplayName] = useState(person.displayName);
  const [name, setName] = useState(person.name);
  const save = async () => {
    const result = await send(USERS, 'PATCH', { id: person.id, displayName: displayName.trim(), name });
    if (result?.ok) onDone(t('people.rename.done', { name: displayName.trim() }));
  };
  return (
    <Question
      open
      title={t('people.rename.title', { name: person.displayName })}
      actionLabel={t('common.save')}
      safeLabel={t('common.cancel')}
      isActionOff={!displayName.trim() || !name.trim()}
      isUnderWay={busy}
      onAction={() => void save()}
      onClose={onClose}
    >
      <Stack spacing={2}>
        <Field autoFocus label={t('people.name')} value={displayName} onChange={event => setDisplayName(event.target.value)} />
        <Field label={t('people.name.signIn')} help={t('people.name.signIn.help')} value={name} autoComplete="off" onChange={event => setName(event.target.value)} />
        <NoticeAlert notice={notice} />
      </Stack>
    </Question>
  );
}

export function SetPassword({ person, onDone, onClose }: PersonQuestionProps) {
  const { t } = useI18n();
  const { busy, notice, send } = useAccountRequest();
  const [password, setPassword] = useState('');
  const save = async () => {
    const result = await send(USERS, 'PATCH', { id: person.id, password });
    if (result?.ok) onDone(t('settings.users.people.passwordSaved', { name: person.displayName }));
  };
  return (
    <Question
      open
      title={t('settings.users.people.newPasswordFor', { name: person.displayName })}
      actionLabel={t('settings.users.people.savePassword')}
      safeLabel={t('common.cancel')}
      isActionOff={password.length < PASSWORD_MIN_LENGTH}
      isUnderWay={busy}
      onAction={() => void save()}
      onClose={onClose}
    >
      <Stack spacing={2}>
        <Field autoFocus type="password" autoComplete="new-password" label={t('settings.encryption.newPassword')}
          help={t('settings.users.add.passwordHelp', { min: PASSWORD_MIN_LENGTH })}
          value={password} onChange={event => setPassword(event.target.value)} />
        <NoticeAlert notice={notice} />
      </Stack>
    </Question>
  );
}

export function RemovePerson({ person: { id, displayName: name }, people, onDone, onClose }: PersonQuestionProps) {
  const { t, tp, formatList } = useI18n();
  const shownWorkspace = useShownWorkspaceName();
  const { busy, notice, send } = useAccountRequest();
  const [deletesWorkspaces, setDeletesWorkspaces] = useState(false);
  const own = people.workspaces.filter(({ ownerType, ownerId }) => ownerType === 'user' && ownerId === id);
  const names = formatList(own.map(workspace => shownWorkspace(workspace.shownName ?? workspace.name)));
  const remove = async () => {
    const result = await send(USERS, 'DELETE', { id, deletesWorkspaces });
    if (result?.ok) onDone(t('people.remove.done', { name }));
  };
  return (
    <Question
      open
      title={t('people.remove.title', { name })}
      description={t('people.remove.body', { name })}
      actionLabel={t('people.remove.yes')}
      safeLabel={t('common.cancel')}
      isUnderWay={busy}
      onAction={() => void remove()}
      onClose={onClose}
    >
      <Stack spacing={2} sx={{ mt: 2 }}>
        {own.length > 0 && (
          <div>
            <FormLabel id="whose-workspaces" sx={{ color: 'text.primary', fontWeight: 570, overflowWrap: 'anywhere' }}>{tp('people.remove.own', own.length, { names, name })}</FormLabel>
            <RadioGroup aria-labelledby="whose-workspaces" value={String(deletesWorkspaces)} onChange={(_event, value) => setDeletesWorkspaces(value === 'true')}>
              <FormControlLabel value="false" control={<Radio />} label={t('people.remove.toMe')} />
              <FormControlLabel value="true" control={<Radio />} label={t('people.remove.toTrash')} />
            </RadioGroup>
          </div>
        )}
        <NoticeAlert notice={notice} />
      </Stack>
    </Question>
  );
}
