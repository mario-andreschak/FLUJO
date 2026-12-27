"use client";

import { Box, Typography } from '@mui/material';
import FirstOwnerPairing from '@/frontend/components/FirstOwnerPairing';
import AppLoading from '@/frontend/components/AppLoading';
import CopyBlock from '@/frontend/components/shared/CopyBlock';
import { Fold, MainButton } from '@/frontend/components/ui';
import { setSelectedWorkspace, workspaceLinkRecoveryUrl } from '@/frontend/utils/workspaceSelection';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import Door from './Door';
import PeopleListGonePage from './PeopleListGone';
import { PeopleNewsRows, usePeopleNews } from './PeopleNews';
import SignInAsSomebodyElse from './SignInAsSomebodyElse';
import { AccountSignIn, OwnerSignIn } from './SignInForms';
import type { NotInYet } from './useWayIn';
import WaysOutOfDeleted from './WaysOutOfDeleted';

const SET_UP_SIGN_IN = 'node bin/flujo.mjs users init <name>';

const PROBLEMS: Readonly<Record<'unavailable' | 'no-sign-in' | 'owner-file-unusable', { words: TranslationKey; command?: string }>> = {
  unavailable: { words: 'shell.bootstrap.noAnswer' },
  'no-sign-in': { words: 'people.start.noSignIn', command: SET_UP_SIGN_IN },
  'owner-file-unusable': { words: 'people.start.ownerFile', command: SET_UP_SIGN_IN },
};

function leaveTo(workspace: string) {
  setSelectedWorkspace(workspace);
  window.location.assign(workspaceLinkRecoveryUrl(workspace));
}

/** An invitation may be the way in. */
function NoWorkspace({ lookAgain }: { lookAgain: () => void }) {
  const { t } = useI18n();
  const people = usePeopleNews(true);
  return (
    <Door isNews title={t('shell.bootstrap.noWorkspace')}>
      <Typography>{t('shell.bootstrap.noWorkspace.whoHelps')}</Typography>
      <PeopleNewsRows {...people} onJoined={lookAgain} />
      <Box><SignInAsSomebodyElse onSignedOut={lookAgain} /></Box>
    </Door>
  );
}

/** What the person sees as long as FLUJO cannot open: the way to sign in, or what is the matter. */
export default function WaitingRoom({ notInYet, isHeldBack = false, lookAgain }: { notInYet: NotInYet; isHeldBack?: boolean; lookAgain: () => void }) {
  const { t } = useI18n();
  switch (notInYet.kind) {
    case 'loading': return <AppLoading />;
    case 'slow': return <AppLoading message="shell.bootstrap.slow" urgent />;
    case 'migrating': return <AppLoading message="shell.bootstrap.migrating" urgent />;
    case 'account-sign-in':
      return <Door title={t('signIn.owner.account.title')}><AccountSignIn onSignedIn={lookAgain} /></Door>;
    case 'owner-auth':
      return (
        <Door title={t('signIn.owner.title')}>
          <OwnerSignIn onSignedIn={lookAgain} />
          <Fold title={t('signIn.owner.pairing.title')}><FirstOwnerPairing onPaired={lookAgain} /></Fold>
        </Door>
      );
    case 'people-list-gone':
      return <PeopleListGonePage gone={notInYet.gone} onBack={lookAgain} />;
    case 'no-workspace':
      return <NoWorkspace lookAgain={lookAgain} />;
    case 'link-not-found': {
      const { name, open } = notInYet;
      return (
        <Door isNews title={name ? t('shell.workspaceNotFound.named', { name }) : t('shell.workspaceNotFound.unnamed')}>
          <Box><MainButton onClick={() => leaveTo(open)}>{t('shell.workspaceNotFound.open', { name: open })}</MainButton></Box>
        </Door>
      );
    }
    case 'workspace-deleted': {
      const { gone, open } = notInYet;
      return (
        <Door isNews title={t('workspace.gone', { name: gone.name })}>
          <WaysOutOfDeleted gone={gone} next={open} onBack={lookAgain} onLeave={() => leaveTo(open!)} />
        </Door>
      );
    }
    case 'folders': {
      const { problem } = notInYet;
      return (
        <Door isNews title={problem ? t(`folders.${problem.kind}`, { folder: problem.folder }) : t('folders.unknown')}>
          {problem?.command && <CopyBlock text={problem.command} />}
          <Typography>{t('folders.goesOn')}</Typography>
          {problem && <Fold title={t('ui.details')}><Typography variant="body2">{problem.reason}</Typography></Fold>}
        </Door>
      );
    }
    case 'not-open-here':
      return (
        <Door isNews title={t(notInYet.itsComputer ? 'shell.bootstrap.onlyItsComputer' : 'shell.bootstrap.notAtThisAddress')}>
          <Box><MainButton onClick={lookAgain}>{t('shell.bootstrap.retry')}</MainButton></Box>
        </Door>
      );
    default: {
      const { words, command } = PROBLEMS[notInYet.kind];
      return (
        <Door isNews title={t(words)}>
          {command && <CopyBlock text={command} />}
          {isHeldBack && <Typography>{t('people.start.onlyHere')}</Typography>}
          {notInYet.kind === 'owner-file-unusable' && <Fold title={t('signIn.owner.pairing.title')}><FirstOwnerPairing onPaired={lookAgain} /></Fold>}
          <Box><MainButton onClick={lookAgain}>{t('shell.bootstrap.retry')}</MainButton></Box>
        </Door>
      );
    }
  }
}
