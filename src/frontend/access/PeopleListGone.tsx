"use client";

import { useState, type ReactNode } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import FirstPersonForm from '@/frontend/components/Settings/accounts/FirstPersonForm';
import CopyBlock from '@/frontend/components/shared/CopyBlock';
import CopyByHand from '@/frontend/components/shared/CopyByHand';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { SavedColours } from '@/frontend/contexts/ThemeContext';
import { useInterval } from '@/frontend/hooks/timing';
import { request } from '@/frontend/utils/request';
import { peopleListGoneIn, type PeopleListGone as Gone } from './peopleListGoneIn';

const LOOK_AGAIN_MS = 5_000;

const COMMANDS: Partial<Record<Gone['installMode'], string>> = {
  container: 'docker compose exec flujo node scripts/accounts-cli.mjs',
  git: 'npm run users --',
};

function Way({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Stack component="section" spacing={1}>
      <Typography component="h2" variant="h3">{title}</Typography>
      {children}
    </Stack>
  );
}

function UseThisList({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { isBusy, failed, run } = useDoing();
  return (
    <>
      <Box>
        <QuietButton sx={{ ml: -1.5 }} loading={isBusy} onClick={() => void run(() => request('/api/accounts/mode', 'POST', { enabled: true }), onDone)}>
          {t('signIn.listGone.useThis')}
        </QuietButton>
      </Box>
      {failed !== undefined && <Alert severity="error"><Reason>{failed}</Reason></Alert>}
    </>
  );
}

interface PeopleListGoneProps {
  gone: Gone;
  /** The list is back, or the person has said how it goes on. */
  onBack: () => void;
}

/** How it goes on for the person at the computer: with buttons here, or with a line for its terminal when this browser is somewhere else. */
function Ways({ gone, onBack }: PeopleListGoneProps) {
  const { t } = useI18n();
  const { problem, installMode, listBelongsAt } = gone;
  const command = COMMANDS[installMode] ?? 'npx flujo-ai users';
  const isHere = listBelongsAt !== undefined;
  return (
    <>
      {!isHere && <Typography>{t('signIn.listGone.onlyThere')}</Typography>}
      <Way title={t('signIn.listGone.putBack')}>
        <Typography>{t(isHere ? 'signIn.listGone.putBackHere' : 'signIn.listGone.putBackThere')}</Typography>
        <CopyBlock text={listBelongsAt ?? `${command} list`} />
      </Way>
      {problem === 'other' && (
        <Way title={t('signIn.listGone.useThisTitle')}>
          <Typography>{t('signIn.listGone.useThisHelp')}</Typography>
          {isHere ? <UseThisList onDone={onBack} /> : <CopyBlock text={`${command} on`} />}
        </Way>
      )}
      <Way title={t('signIn.listGone.newPerson')}>
        <Typography>{t('signIn.listGone.newPersonHelp')}</Typography>
        {isHere
          ? (
            <Box sx={{ pt: 1 }}><FirstPersonForm action={t('signIn.listGone.newPersonSubmit')} onDone={onBack} /></Box>
          )
          : (
            <>
              <Typography>{t('signIn.listGone.newPersonName')}</Typography>
              <CopyBlock text={`${command} init anna`} />
            </>
          )}
      </Way>
    </>
  );
}

/** Why nobody can sign in while the list of people is not there, and how it goes on. It looks for the list again by itself. */
export function PeopleListGone({ gone, onBack }: PeopleListGoneProps) {
  const { t } = useI18n();
  const [now, setNow] = useState(gone);
  const look = async () => {
    const answer = await fetch('/api/accounts/session', { cache: 'no-store' }).catch(() => undefined);
    if (!answer) return;
    const stillGone = await peopleListGoneIn(answer);
    if (stillGone) setNow(stillGone);
    else if (answer.ok) onBack();
  };
  useInterval(() => { void look(); }, LOOK_AGAIN_MS);
  return (
    <Stack component="main" spacing={3} sx={{ width: '100%', maxWidth: 560, mx: 'auto', px: 2, py: { xs: 4, sm: 8 } }}>
      <Stack spacing={1} role="alert">
        <Typography id="people-list-gone" component="h1" variant="h1">{t(`signIn.listGone.title.${now.problem}`)}</Typography>
        <Typography>{t('signIn.listGone.nothingLost')}</Typography>
      </Stack>
      <Ways gone={now} onBack={onBack} />
    </Stack>
  );
}

/** The same before FLUJO opens, in the colours this browser remembers. */
export default function PeopleListGonePage(props: PeopleListGoneProps) {
  return <SavedColours><PeopleListGone {...props} /><CopyByHand /></SavedColours>;
}
