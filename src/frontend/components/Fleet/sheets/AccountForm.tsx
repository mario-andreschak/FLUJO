'use client';

import { useEffect, useState } from 'react';
import { Alert, Link, MenuItem, Stack, Typography } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { FLEET_PROVIDERS, type FleetAccountAnswer, type FleetModalProfileOffer, type FleetProblem, type FleetProvider, type FleetProviderAccountView } from '@/shared/types/fleet';
import { FLEET_API, fleetRequest, type FleetResult } from '../api';
import FleetProblemAlert from '../FleetProblemAlert';
import { PROVIDER_NAMES } from '../fleetText';
import { PROVIDER_INFO } from '../providers';
import type { FleetActionRunner } from '../useFleetAction';
import SheetButtons from './SheetButtons';

const CHECK_TIMEOUT_MS = 60_000;

/** The Modal login this computer already has. */
function useModalLogin(isWanted: boolean): FleetModalProfileOffer | null {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [offer, setOffer] = useState<FleetModalProfileOffer | null>(null);
  useEffect(() => {
    if (!isWanted) return undefined;
    let isCurrent = true;
    void fleetRequest<FleetModalProfileOffer>(FLEET_API.modalProfile, {}, translate.current).then((result) => {
      if (isCurrent) setOffer(result.ok && result.data?.available ? result.data : null);
    });
    return () => { isCurrent = false; };
  }, [isWanted, translate]);
  return isWanted ? offer : null;
}

/** Links an account at a cloud provider. The key is checked there before it is kept. */
export default function AccountForm({ provider: fixed, actions, onSaved, onCancel }: {
  /** Without it the person picks one. */
  provider?: FleetProvider;
  actions: FleetActionRunner;
  onSaved: (account: FleetProviderAccountView) => void;
  onCancel?: () => void;
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<FleetProvider>(fixed ?? 'modal');
  const [values, setValues] = useState<Record<string, string>>({});
  const [label, setLabel] = useState('');
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const provider = fixed ?? picked;
  const info = PROVIDER_INFO[provider];
  const name = PROVIDER_NAMES[provider];
  const offer = useModalLogin(provider === 'modal');
  const isBusy = actions.isPending(`account:${provider}`) || actions.isPending('account:modal-profile');
  const isMissing = info.fields.some((field) => !field.optional && !values[field.name]?.trim());

  const finish = (answer: FleetResult<FleetAccountAnswer>) => {
    if (!answer.ok) {
      setProblem(answer.problem);
      return;
    }
    const account = answer.data?.account;
    if (account?.status === 'invalid' && account.problem) setProblem(account.problem);
    else if (account) onSaved(account);
  };
  const save = async () => {
    setProblem(null);
    const secret = Object.fromEntries(info.fields.map((field) => [field.name, (values[field.name] ?? '').trim()]).filter(([, value]) => value));
    finish(await actions.run<FleetAccountAnswer>(`account:${provider}`, FLEET_API.accounts, {
      method: 'POST', body: { provider, label: label.trim() || undefined, secret }, timeoutMs: CHECK_TIMEOUT_MS,
    }));
  };
  const connectModal = async () => {
    setProblem(null);
    finish(await actions.run<FleetAccountAnswer>('account:modal-profile', FLEET_API.modalProfile, { method: 'POST', body: {}, timeoutMs: CHECK_TIMEOUT_MS }));
  };

  return (
    <Stack component="form" noValidate aria-label={t('fleet.account.formLabel', { provider: name })} spacing={2} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {!fixed && (
        <Field select label={t('fleet.account.pickProvider')} value={provider} onChange={(event) => { setPicked(event.target.value as FleetProvider); setProblem(null); }}>
          {FLEET_PROVIDERS.map((entry) => <MenuItem key={entry} value={entry}>{PROVIDER_NAMES[entry]}</MenuItem>)}
        </Field>
      )}
      <div>
        <Typography>{t(info.where)}</Typography>
        <Typography variant="body2" color="textSecondary">{t(info.access)}</Typography>
        <Link href={info.keyUrl} target="_blank" rel="noopener noreferrer" variant="body2">
          {provider === 'docker' ? t('fleet.account.getDocker') : t('fleet.account.makeKey', { provider: name })}
        </Link>
      </div>
      {offer && (
        <Alert severity="info" action={<QuietButton size="small" disabled={isBusy} onClick={() => { void connectModal(); }}>{t('fleet.account.useModalLogin')}</QuietButton>}>
          {t('fleet.account.modalFound', { where: offer.source === 'environment' ? t('fleet.account.modalFromEnv') : t('fleet.account.modalFromFile', { profile: offer.profile ?? 'default' }) })}
          {offer.workspace && ` ${t('fleet.account.modalWorkspace', { workspace: offer.workspace })}`}
        </Alert>
      )}
      {info.fields.map((field) => (
        <Field
          key={`${provider}:${field.name}`}
          label={t(field.label)}
          type={field.secret ? 'password' : 'text'}
          autoComplete="off"
          required={!field.optional}
          value={values[field.name] ?? ''}
          onChange={(event) => setValues((now) => ({ ...now, [field.name]: event.target.value }))}
          slotProps={{ htmlInput: { spellCheck: false, 'data-lpignore': 'true' } }}
        />
      ))}
      <Field label={t('fleet.account.label')} help={t('fleet.account.labelHelp')} value={label} onChange={(event) => setLabel(event.target.value)} />
      {problem && <FleetProblemAlert problem={problem} />}
      <SheetButtons>
        {onCancel && <QuietButton disabled={isBusy} onClick={onCancel}>{t('fleet.common.cancel')}</QuietButton>}
        <MainButton type="submit" disabled={isBusy || isMissing}>
          {isBusy ? t('fleet.account.checking', { provider: name }) : t(provider === 'docker' ? 'fleet.account.checkDocker' : 'fleet.account.checkAndSave')}
        </MainButton>
      </SheetButtons>
    </Stack>
  );
}
