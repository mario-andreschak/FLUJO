'use client';

import { useState, type FormEvent } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { ChoiceCards, CopyButton, Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { TOKEN_SCOPES_FOR_EVERYTHING, TOKEN_SCOPES_TO_USE } from '@/shared/types/accountRules';
import { type ApiToken } from './types';
import { NoticeAlert, useAccountRequest } from './useAccountRequest';

const SCOPES = { use: TOKEN_SCOPES_TO_USE, everything: TOKEN_SCOPES_FOR_EVERYTHING };
type May = keyof typeof SCOPES;

const mayDo = ({ scopes }: ApiToken): May => SCOPES.everything.every(scope => scopes.includes(scope)) ? 'everything' : 'use';

/** `isWanted`: the person comes here to make one. */
export default function TokensPanel({ tokens, loadedAt, isWanted, reload }: { tokens: ApiToken[]; loadedAt: number; isWanted: boolean; reload: () => void }) {
  const { t, formatDay } = useI18n();
  const { busy, notice, setNotice, send } = useAccountRequest();
  const [label, setLabel] = useState('');
  const [may, setMay] = useState<May>('use');
  const [newToken, setNewToken] = useState<string | null>(null);
  const shown = tokens.filter(token => token.revokedAt === null);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = await send('/api/accounts/tokens', 'POST', { ...(label.trim() && { label: label.trim() }), scopes: SCOPES[may] });
    if (!result?.ok) return;
    setNewToken(typeof result.body.token === 'string' ? result.body.token : null);
    setLabel('');
    setMay('use');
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
              const date = formatDay(token.expiresAt);
              return (
                <Box component="li" key={token.id} sx={{ display: 'flex', alignItems: 'center', gap: 2, flexWrap: 'wrap' }}>
                  <Typography sx={{ fontWeight: 600 }}>{token.label ?? t('settings.users.tokens.noLabel')}</Typography>
                  <Typography variant="body2" color="textSecondary">
                    {t(`settings.users.tokens.may.${mayDo(token)}`)}
                    {' · '}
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
            <Box>
              <CopyButton text={newToken} />
              <QuietButton onClick={() => setNewToken(null)}>{t('settings.users.tokens.done')}</QuietButton>
            </Box>
          </Stack>
        </Alert>
      )}
      <Box component="form" onSubmit={create} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, maxWidth: 480 }}>
        <Field label={t('settings.users.tokens.label')} value={label} disabled={busy}
          autoFocus={isWanted} onChange={event => setLabel(event.target.value)} />
        <ChoiceCards
          label={t('settings.users.tokens.may')}
          value={may}
          onChange={setMay}
          options={(['use', 'everything'] as const).map(value => ({
            value, label: t(`settings.users.tokens.may.${value}`), about: t(`settings.users.tokens.may.${value}.about`),
          }))}
        />
        <Box><QuietButton type="submit" disabled={busy} sx={{ ml: -1 }}>{t('settings.users.tokens.create')}</QuietButton></Box>
      </Box>
      <NoticeAlert notice={notice} />
    </Stack>
  );
}
