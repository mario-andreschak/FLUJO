'use client';

import { Alert, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { nameOfApp, type AppConfig, type AppState } from './appFacts';
import PlainText from './PlainText';
import { useAppSignIn } from './useAppSignIn';

/** Signing in to an app and out again. Nothing for one that needs none. */
export default function AppSignIn({ app, state, authorization, asksForMoreRights = false, ...rest }: {
  app: AppConfig;
  state?: AppState;
  asksForMoreRights?: boolean;
} & Omit<Parameters<typeof useAppSignIn>[0], 'name'>) {
  const { t } = useI18n();
  const { wanted, isBusy, failed, page, signIn, confirmPage, declinePage, signOut } = useAppSignIn({ name: app.name, authorization, ...rest });
  const isNeeded = state?.kind === 'signIn';
  const isSignedIn = 'oauthTokens' in app && app.oauthTokens !== undefined;
  if (state?.kind === 'off' || (!isNeeded && !wanted && !isSignedIn && !page)) return null;
  const isAgain = isNeeded && state.isAgain;

  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      {isNeeded && (
        <Typography color="textSecondary">
          {authorization?.blockingAuthorization?.message ?? t(isAgain ? 'apps.signIn.ended' : 'apps.signIn.needed')}
        </Typography>
      )}
      {!isNeeded && (wanted || asksForMoreRights) && (
        <Typography color="textSecondary">{wanted?.message ?? t('apps.signIn.canDoMore', { account: wanted?.label ?? nameOfApp(app) })}</Typography>
      )}
      {page ? (
        <Stack spacing={1.5} role="group" aria-label={t('apps.signIn')}>
          <Typography>{page.message ?? t('apps.signIn.wantsPage', { name: nameOfApp(app) })}</Typography>
          <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{page.origin}</Typography>
          {page.hasPunycode && <Alert severity="warning">{t('apps.signIn.oddAddress')}</Alert>}
          <PlainText label={t('apps.signIn.wholeAddress')}>{page.url}</PlainText>
          <Stack direction="row" spacing={1}>
            <MainButton onClick={confirmPage}>{t('apps.signIn.openPage')}</MainButton>
            <QuietButton onClick={declinePage}>{t('common.cancel')}</QuietButton>
          </Stack>
        </Stack>
      ) : (isNeeded || wanted || asksForMoreRights) && (
        <MainButton loading={isBusy} onClick={signIn}>{t(isAgain || asksForMoreRights ? 'apps.signIn.again' : 'apps.signIn')}</MainButton>
      )}
      <Failed reason={failed}>{t('apps.signIn.failed')}</Failed>
      {isSignedIn && !page && <QuietButton changes sx={{ ml: -1.5 }} loading={isBusy && !isNeeded} onClick={signOut}>{t('apps.signOut')}</QuietButton>}
    </Stack>
  );
}
