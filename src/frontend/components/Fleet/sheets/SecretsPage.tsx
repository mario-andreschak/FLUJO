'use client';

import { Box, Stack, Typography } from '@mui/material';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { SecretsTravel } from './secretsToSend';
import SheetButtons from './SheetButtons';

/** Says by name which keys and sign-ins are about to leave this computer. */
export default function SecretsPage({ names, travel, onSend, onWithout, onBack }: {
  names: readonly string[];
  travel: SecretsTravel;
  onSend: () => void;
  onWithout: () => void;
  onBack: () => void;
}) {
  const { t, formatList } = useI18n();
  const name = formatList(names);
  const areSeveral = names.length > 1;
  const lines = ([
    ['fleet.copy.secretsModels', travel.models],
    ['fleet.copy.secretsTools', travel.tools],
    ['fleet.copy.secretsLogins', travel.logins],
  ] as const).flatMap(([key, names]) => (names.length > 0 ? [t(key, { list: formatList(names) })] : []));
  return (
    <Stack spacing={1.5}>
      <Typography component="h3" variant="h3">{t('fleet.copy.secretsTitle', { name })}</Typography>
      <Typography>{areSeveral ? t('fleet.copy.secretsIntroSeveral') : t('fleet.copy.secretsIntro', { name })}</Typography>
      <Box component="ul" sx={{ m: 0, pl: 2.5 }}>{lines.map((line) => <Typography component="li" key={line} sx={{ overflowWrap: 'anywhere' }}>{line}</Typography>)}</Box>
      <Typography color="textSecondary">{areSeveral ? t('fleet.copy.secretsAfterSeveral') : t('fleet.copy.secretsAfter', { name })}</Typography>
      <SheetButtons>
        <QuietButton autoFocus onClick={onBack}>{t('ui.back')}</QuietButton>
        <QuietButton onClick={onWithout}>{t('fleet.copy.secretsWithout')}</QuietButton>
        <MainButton onClick={onSend}>{t('fleet.copy.secretsSend')}</MainButton>
      </SheetButtons>
    </Stack>
  );
}
