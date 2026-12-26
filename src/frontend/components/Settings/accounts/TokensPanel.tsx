'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { type ApiToken } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

export default function TokensPanel({ tokens, loadedAt, reload }: { tokens: ApiToken[]; loadedAt: number; reload: () => void }) {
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
      <Typography variant="body2" color="textSecondary">{t('settings.users.tokens.intro')}</Typography>
      {shown.length === 0
        ? <Typography variant="body2">{t('settings.users.tokens.none')}</Typography>
        : (
          <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {shown.map(token => {
              const date = formatDate(token.expiresAt, { dateStyle: 'medium' });
              return (
                <Box component="li" key={token.id} sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 600 }}>{token.label ?? t('settings.users.tokens.noLabel')}</Typography>
                  <Typography variant="body2" color="textSecondary">
                    {token.expiresAt <= loadedAt
                      ? t('settings.users.tokens.expiredOn', { date })
                      : t('settings.users.tokens.expiresOn', { date })}
                  </Typography>
                  <QuietButton disabled={busy}
                    aria-label={token.label === undefined
                      ? t('settings.users.tokens.revokeUnlabelled')
                      : t('settings.users.tokens.revokeLabel', { label: token.label })}
                    onClick={() => void revoke(token)}>
                    {t('settings.users.tokens.revoke')}
                  </QuietButton>
                </Box>
              );
            })}
          </Stack>
        )}
      {newToken && (
        <Alert severity="success" role="status">
          <Stack spacing={1}>
            <span>{t('settings.users.tokens.copyNow')}</span>
            <Field label={t('settings.users.tokens.newToken')} value={newToken}
              slotProps={{ htmlInput: { readOnly: true } }} onFocus={event => event.target.select()} />
            <Box><QuietButton onClick={() => setNewToken(null)}>{t('settings.users.tokens.done')}</QuietButton></Box>
          </Stack>
        </Alert>
      )}
      <Box component="form" onSubmit={create} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, maxWidth: 480 }}>
        <Field label={t('settings.users.tokens.label')} value={label} disabled={busy}
          onChange={event => setLabel(event.target.value)} />
        <Box><QuietButton type="submit" disabled={busy} sx={{ ml: -1 }}>{t('settings.users.tokens.create')}</QuietButton></Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
