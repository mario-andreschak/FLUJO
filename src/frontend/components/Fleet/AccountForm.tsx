'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Link, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import type { FleetAccountAnswer, FleetModalProfileOffer, FleetProblem, FleetProvider, FleetProviderAccountView } from '@/shared/types/fleet';
import { FLEET_PROVIDERS } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { FLEET_API, fleetRequest } from './api';
import FleetProblemAlert from './FleetProblemAlert';
import KindLogo from './KindLogo';
import { PROVIDER_NAMES, relativeTime } from './fleetText';
import { PROVIDER_INFO } from './providers';
import type { FleetActionRunner } from './useFleetAction';

export interface AccountFormProps {
  /** Fixed provider (the cloud step); without it the person picks one. */
  provider?: FleetProvider;
  actions: FleetActionRunner;
  onSaved: (account: FleetProviderAccountView) => void;
  onCancel?: () => void;
}

const CHECK_TIMEOUT_MS = 60_000;

export function AccountIdentity({ account }: { account: FleetProviderAccountView }) {
  const { t, formatNumber, localeInfo } = useI18n();
  const amount = typeof account.balanceUsd === 'number' ? formatNumber(account.balanceUsd, { style: 'currency', currency: 'USD' }) : null;
  const balanceIsOlder = Boolean(account.balanceReadAt && account.checkedAt && account.balanceReadAt < account.checkedAt);
  const balance = amount && (balanceIsOlder
    ? t('fleet.account.balanceFrom', { amount, when: relativeTime(account.balanceReadAt, localeInfo.languageTag, t) })
    : t('fleet.account.balance', { amount }));
  const parts = [account.identity ? t('fleet.account.signedInAs', { identity: account.identity }) : null, balance].filter(Boolean);
  return parts.length ? <>{parts.join(' · ')}</> : null;
}

/**
 * Links one provider account: the key fields, where the key is made and what access it needs. The key is checked
 * with the provider before it is saved; a refusal shows the provider's own words.
 */
export default function AccountForm({ provider: fixed, actions, onSaved, onCancel }: AccountFormProps) {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [picked, setPicked] = useState<FleetProvider>(fixed ?? 'modal');
  const provider = fixed ?? picked;
  const info = PROVIDER_INFO[provider];
  const [values, setValues] = useState<Record<string, string>>({});
  const [label, setLabel] = useState('');
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const [saved, setSaved] = useState<FleetProviderAccountView | null>(null);
  const [offer, setOffer] = useState<FleetModalProfileOffer | null>(null);
  const busy = actions.isPending(`account:${provider}`) || actions.isPending('account:modal-profile');

  useEffect(() => {
    if (provider !== 'modal') return undefined;
    let current = true;
    void fleetRequest<FleetModalProfileOffer>(FLEET_API.modalProfile, {}, translate.current).then((result) => {
      if (current) setOffer(result.ok && result.data?.available ? result.data : null);
    });
    return () => { current = false; };
  }, [provider, translate]);

  const finish = (answer: Awaited<ReturnType<typeof actions.run<FleetAccountAnswer>>>) => {
    if (!answer.ok) {
      setProblem(answer.problem);
      return;
    }
    const account = answer.data?.account;
    if (!account) return;
    if (account.status === 'invalid' && account.problem) {
      setProblem(account.problem);
      return;
    }
    setSaved(account);
    setValues({});
    onSaved(account);
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const secret = Object.fromEntries(info.fields.map((field) => [field.name, (values[field.name] ?? '').trim()]).filter(([, value]) => value));
    finish(await actions.run<FleetAccountAnswer>(`account:${provider}`, FLEET_API.accounts, {
      method: 'POST', body: { provider, label: label.trim() || undefined, secret }, timeoutMs: CHECK_TIMEOUT_MS,
    }));
  };

  const importModal = async () => {
    setProblem(null);
    finish(await actions.run<FleetAccountAnswer>('account:modal-profile', FLEET_API.modalProfile, { method: 'POST', body: {}, timeoutMs: CHECK_TIMEOUT_MS }));
  };

  const missing = info.fields.some((field) => !field.optional && !(values[field.name] ?? '').trim());

  return (
    <Stack component="form" spacing={2} onSubmit={(event) => { void submit(event); }} aria-label={t('fleet.account.formLabel', { provider: PROVIDER_NAMES[provider] })} noValidate>
      {!fixed && (
        <ToggleButtonGroup
          exclusive
          value={provider}
          onChange={(_, next: FleetProvider | null) => { if (next) { setPicked(next); setProblem(null); setSaved(null); } }}
          aria-label={t('fleet.account.pickProvider')}
          sx={{ flexWrap: 'wrap', gap: 1, '& .MuiToggleButton-root': { border: '1px solid', borderColor: 'divider', borderRadius: '12px !important', textTransform: 'none', gap: 1, px: 1.5, fontWeight: 700 } }}
        >
          {FLEET_PROVIDERS.map((entry) => (
            <ToggleButton key={entry} value={entry} aria-label={PROVIDER_NAMES[entry]}>
              <KindLogo kind={entry} size={24} />
              {PROVIDER_NAMES[entry]}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      )}

      <Box sx={{ borderRadius: 2.5, p: 1.5, bgcolor: 'action.hover' }}>
        <Typography variant="body2" sx={{ fontWeight: 650 }}>{t(info.where)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>{t(info.access)}</Typography>
        <Link href={info.keyUrl} target="_blank" rel="noopener noreferrer" variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.4, mt: 0.75, fontWeight: 650 }}>
          {provider === 'docker' ? t('fleet.account.getDocker') : t('fleet.account.makeKey', { provider: PROVIDER_NAMES[provider] })}
          <OpenInNewRounded sx={{ fontSize: 14 }} />
        </Link>
      </Box>

      {provider === 'modal' && offer && !saved && (
        <Alert
          severity="info"
          variant="outlined"
          sx={{ borderRadius: 2.5 }}
          action={(
            <Button color="inherit" size="small" disabled={busy} onClick={() => { void importModal(); }} sx={{ whiteSpace: 'nowrap', fontWeight: 700 }}>
              {t('fleet.account.useModalLogin')}
            </Button>
          )}
        >
          {t('fleet.account.modalFound', {
            where: offer.source === 'environment' ? t('fleet.account.modalFromEnv') : t('fleet.account.modalFromFile', { profile: offer.profile ?? 'default' }),
          })}
          {offer.workspace && <Box component="span" sx={{ display: 'block', fontWeight: 650 }}>{t('fleet.account.modalWorkspace', { workspace: offer.workspace })}</Box>}
        </Alert>
      )}

      {info.fields.map((field) => (
        <TextField
          key={`${provider}:${field.name}`}
          label={t(field.label)}
          type={field.secret ? 'password' : 'text'}
          autoComplete="off"
          required={!field.optional}
          value={values[field.name] ?? ''}
          onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))}
          fullWidth
          size="small"
          slotProps={{ htmlInput: { spellCheck: false, 'data-lpignore': 'true' } }}
        />
      ))}
      <TextField
        label={t('fleet.account.label')}
        helperText={t('fleet.account.labelHelp')}
        value={label}
        onChange={(event) => setLabel(event.target.value)}
        fullWidth
        size="small"
      />

      {problem && <FleetProblemAlert problem={problem} />}
      {saved && (
        <Alert severity="success" variant="outlined" sx={{ borderRadius: 2.5 }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>{t('fleet.account.linked', { provider: PROVIDER_NAMES[provider] })}</Typography>
          <Typography variant="body2"><AccountIdentity account={saved} /></Typography>
        </Alert>
      )}

      <Stack direction="row" spacing={1} sx={{ justifyContent: 'flex-end' }}>
        {onCancel && <Button onClick={onCancel} disabled={busy}>{t('fleet.common.cancel')}</Button>}
        <Button
          type="submit"
          variant="contained"
          disabled={busy || missing}
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}
          sx={{ fontWeight: 700 }}
        >
          {busy ? t('fleet.account.checking', { provider: PROVIDER_NAMES[provider] }) : provider === 'docker' ? t('fleet.account.checkDocker') : t('fleet.account.checkAndSave')}
        </Button>
      </Stack>
    </Stack>
  );
}
