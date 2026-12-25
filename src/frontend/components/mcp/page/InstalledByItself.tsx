'use client';

import Link from 'next/link';
import { Link as TextLink, Stack, Typography } from '@mui/material';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPManagerConfig } from '@/shared/types/mcp';

/** Which AI added this app without the person, when, and what for. */
export default function InstalledByItself({ about: { at, agent, chat, why } }: { about: NonNullable<MCPManagerConfig['installedByItself']> }) {
  const { t, formatDate } = useI18n();
  const date = formatDate(at, { dateStyle: 'long', timeStyle: 'short' });
  return (
    <Stack spacing={0.5} sx={{ alignItems: 'flex-start', overflowWrap: 'anywhere' }}>
      <Typography variant="body2" color="textSecondary">{agent ? t('apps.byItself.agent', { agent, date }) : t('apps.byItself.flujo', { date })}</Typography>
      {why && <Typography variant="body2" color="textSecondary">{t('apps.byItself.why', { why })}</Typography>}
      {chat && <TextLink component={Link} variant="body2" href={chatAddress(chat)}>{t('apps.byItself.chat')}</TextLink>}
    </Stack>
  );
}
