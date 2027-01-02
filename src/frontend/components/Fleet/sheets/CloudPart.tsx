'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import AcUnitRounded from '@mui/icons-material/AcUnitRounded';
import BoltRounded from '@mui/icons-material/BoltRounded';
import ComputerRounded from '@mui/icons-material/ComputerRounded';
import FlightTakeoffRounded from '@mui/icons-material/FlightTakeoffRounded';
import Spinner from '@/frontend/components/shared/Spinner';
import { ChoiceCards, Field, Fold, MainButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsShown } from '@/frontend/hooks/useIsShown';
import {
  FLEET_PROVIDERS, type FleetCopyItem, type FleetCreateMachineRequest, type FleetCreateMachineResult, type FleetMachineSize, type FleetMachineStorage,
  type FleetPowerMode, type FleetProblem, type FleetProvider, type FleetProviderAccountView,
} from '@/shared/types/fleet';
import { FLEET_API } from '../api';
import { FALLBACK_SIZES, STEP_LABELS, defaultSize, sameSize } from '../cloudSteps';
import FleetProblemAlert from '../FleetProblemAlert';
import { PROVIDER_NAMES, dollars } from '../fleetText';
import type { PageParts } from '../page/pageParts';
import { problemWords } from '../problemWords';
import { PROVIDER_INFO } from '../providers';
import type { useMachinesInfo } from '../useMachinesInfo';
import AccountForm from './AccountForm';
import AccountList, { accountsLeft } from './AccountList';
import CloudStorage from './CloudStorage';
import CopyPicker from './CopyPicker';
import { useLocalItems } from './localItems';
import { runpodSizesFor, runpodStorage } from './runpodStorage';
import SecretsPage from './SecretsPage';
import { secretsToSend, travelsAnything, withoutSecrets } from './secretsToSend';
import SheetButtons from './SheetButtons';
import { PowerOptions, SizeOptions } from './SizeAndPower';

const CREATE_TIMEOUT_MS = 90_000;
const IDLE_MINUTES = 15;

const PROVIDER_ICONS: Record<FleetProvider, typeof BoltRounded> = { docker: ComputerRounded, modal: AcUnitRounded, runpod: BoltRounded, fly: FlightTakeoffRounded };

interface CloudPartProps {
  accounts: readonly FleetProviderAccountView[];
  page: PageParts;
  building: ReturnType<typeof useMachinesInfo>;
  onAccountsChanged: () => Promise<unknown>;
  /** It goes on in the details of the new machine. */
  onStarted: (creationId: string) => void;
}

/** Everything about the new machine once its account works. */
function CloudForm({ provider, accounts, page, building, onStarted }: Omit<CloudPartProps, 'onAccountsChanged'> & { provider: FleetProvider }) {
  const words = useI18n();
  const { t } = words;
  const isShown = useIsShown();
  const [accountId, setAccountId] = useState(accounts[0].accountId);
  const [name, setName] = useState('');
  const [region, setRegion] = useState('');
  const [size, setSize] = useState<FleetMachineSize | null>(null);
  const [storage, setStorage] = useState<FleetMachineStorage | null>(null);
  const [{ power, idleMinutes }, setPower] = useState<{ power: FleetPowerMode; idleMinutes: number }>({ power: 'sleep-when-idle', idleMinutes: IDLE_MINUTES });
  const [isCopyOpen, setIsCopyOpen] = useState(false);
  const [chosen, setChosen] = useState<FleetCopyItem[]>([]);
  const [withSecrets, setWithSecrets] = useState(false);
  const [withMemories, setWithMemories] = useState(true);
  const [isAsking, setIsAsking] = useState(false);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const items = useLocalItems(isCopyOpen);
  const { info, loading, problem: infoProblem, reload } = building;

  const offered = info?.sizes[provider] ?? [];
  const hasStorageChoice = provider === 'runpod' && offered.some((preset) => preset.size.gpu);
  const sizes = offered.length === 0 ? FALLBACK_SIZES : hasStorageChoice ? runpodSizesFor(offered, storage) : offered;
  const chosenSize = size ?? defaultSize(sizes);
  const perHour = sizes.find((preset) => chosenSize && sameSize(preset.size, chosenSize))?.cost?.perHourUsd;
  const usualName = t('fleet.cloud.defaultName', { provider: PROVIDER_NAMES[provider] });
  const machineName = name.trim() || usualName;
  const travel = secretsToSend(chosen, items);
  const isStarting = page.actions.isPending('create');

  const start = async (secrets: boolean) => {
    setIsAsking(false);
    setWithSecrets(secrets);
    setProblem(null);
    if (!chosenSize) return;
    const body: FleetCreateMachineRequest = {
      provider,
      accountId,
      name: machineName,
      size: chosenSize,
      region: region.trim() || undefined,
      power,
      idleMinutes: power === 'sleep-when-idle' ? idleMinutes : undefined,
      ...(provider === 'runpod' ? { storage: runpodStorage(chosenSize, storage) } : {}),
      copy: chosen.length > 0 ? { items: secrets ? chosen : withoutSecrets(chosen), withSecrets: secrets, ...(withMemories ? {} : { withMemories: false }) } : undefined,
    };
    const result = await page.actions.run<FleetCreateMachineResult>('create', FLEET_API.machines, { method: 'POST', body, timeoutMs: CREATE_TIMEOUT_MS });
    if (!result.ok) {
      if (isShown.current) setProblem(result.problem);
      else page.say(t('machines.several.reason', { machines: machineName, reason: problemWords(result.problem, t, words.locale).title }));
      return;
    }
    reload();
    onStarted(result.data.creationId);
  };
  const ask = () => {
    if (withSecrets && travelsAnything(travel)) setIsAsking(true);
    else void start(withSecrets);
  };

  if (isAsking) return <SecretsPage names={[machineName]} travel={travel} onSend={() => { void start(true); }} onWithout={() => { void start(false); }} onBack={() => setIsAsking(false)} />;
  return (
    <Stack component="form" spacing={2.5} onSubmit={(event) => { event.preventDefault(); ask(); }}>
      {accounts.length > 1 && (
        <Field select label={t('fleet.cloud.account')} value={accountId} onChange={(event) => setAccountId(event.target.value)}>
          {accounts.map((account) => <MenuItem key={account.accountId} value={account.accountId}>{[account.label, account.identity].filter(Boolean).join(' · ')}</MenuItem>)}
        </Field>
      )}
      <Field label={t('fleet.cloud.name')} value={name} placeholder={usualName} onChange={(event) => setName(event.target.value)} slotProps={{ htmlInput: { maxLength: 64 } }} />
      {provider !== 'docker' && (
        <Field label={t('fleet.cloud.region')} value={region} placeholder={t('fleet.cloud.regionDefault')} onChange={(event) => setRegion(event.target.value)} slotProps={{ htmlInput: { maxLength: 40, spellCheck: false } }} />
      )}
      <Section title={t('fleet.cloud.size')}>
        {loading && !info ? <Spinner /> : <SizeOptions sizes={sizes} value={chosenSize} onChange={setSize} name={t('fleet.cloud.size')} />}
        {!loading && offered.length === 0 && !infoProblem && <Typography variant="body2" color="textSecondary">{t('fleet.cloud.noPrices')}</Typography>}
        {infoProblem && <FleetProblemAlert dense severity="warning" problem={infoProblem} heading={t('fleet.cloud.sizesUnreadable')} onRetry={reload} />}
      </Section>
      {provider === 'runpod' && <CloudStorage size={chosenSize} hasChoice={hasStorageChoice} value={runpodStorage(chosenSize, storage)} onChange={setStorage} />}
      <Section title={t('fleet.power.title')}>
        <PowerOptions provider={provider} power={power} idleMinutes={idleMinutes} onChange={(next, minutes) => setPower({ power: next, idleMinutes: minutes })} />
      </Section>
      <Fold
        open={isCopyOpen}
        onToggle={setIsCopyOpen}
        title={chosen.length > 0 ? t('machines.cloud.copyChosen', { count: words.formatNumber(chosen.length) }) : t('fleet.cloud.copyTitle')}
      >
        <CopyPicker
          items={items}
          value={chosen}
          onChange={setChosen}
          withSecrets={withSecrets}
          onWithSecretsChange={setWithSecrets}
          withMemories={withMemories}
          onWithMemoriesChange={setWithMemories}
        />
      </Fold>
      {problem && <FleetProblemAlert problem={problem} onRetry={ask} retrying={isStarting} />}
      <SheetButtons>
        <Typography color="textSecondary" sx={{ flex: '1 1 200px' }}>
          {perHour === undefined ? t('fleet.cloud.costUnknown') : t('fleet.cloud.costSummary', { amount: dollars(perHour, words) })}
        </Typography>
        <MainButton type="submit" disabled={isStarting || !chosenSize}>{isStarting ? t('fleet.cloud.startingButton') : t('common.create')}</MainButton>
      </SheetButtons>
    </Stack>
  );
}

/** Rents a machine and sets FLUJO up on it: where, which account, how big. */
export default function CloudPart({ accounts, onAccountsChanged, ...rest }: CloudPartProps) {
  const { t, tp } = useI18n();
  const [provider, setProvider] = useState<FleetProvider | null>(null);
  const others = (rest.building.info?.creations ?? []).filter(({ state }) => state === 'running');
  const connected = accountsLeft(accounts, rest.page).filter(({ status }) => status === 'linked').length;
  const ofProvider = accounts.filter((account) => account.provider === provider);
  const usable = ofProvider.filter(({ status }) => status !== 'invalid');
  const accountState = (entry: FleetProvider) => {
    const statuses = accounts.filter((account) => account.provider === entry).map(({ status }) => status);
    if (statuses.includes('linked')) return t('fleet.cloud.accountReady');
    return t(statuses.includes('invalid') ? 'fleet.cloud.accountBroken' : 'fleet.cloud.noAccount');
  };
  return (
    <Stack spacing={2.5}>
      <Typography color="textSecondary">{t('fleet.cloud.intro')}</Typography>
      {others.map(({ creationId, name, step }) => <Typography key={creationId} variant="body2" color="textSecondary">{t('fleet.cloud.alreadyMaking', { name, step: t(STEP_LABELS[step]) })}</Typography>)}
      <ChoiceCards<FleetProvider>
        label={t('fleet.cloud.where')}
        value={provider ?? undefined}
        onChange={setProvider}
        options={FLEET_PROVIDERS.map((entry) => {
          const Icon = PROVIDER_ICONS[entry];
          return { value: entry, label: PROVIDER_NAMES[entry], about: [t(PROVIDER_INFO[entry].blurb), accountState(entry)], icon: <Icon /> };
        })}
      />
      {connected > 0 && (
        <Fold title={`${t('fleet.accounts.title')} · ${tp('machines.accounts.connected', connected)}`}>
          <AccountList accounts={accounts} page={rest.page} onChanged={onAccountsChanged} />
        </Fold>
      )}
      {provider && usable.length === 0 && (
        <Section title={t('fleet.cloud.linkAccount', { provider: PROVIDER_NAMES[provider] })} description={ofProvider.length > 0 ? t('fleet.cloud.accountInvalid') : undefined}>
          <AccountForm key={provider} provider={provider} actions={rest.page.actions} onSaved={() => { void onAccountsChanged(); }} />
        </Section>
      )}
      {provider && usable.length > 0 && <CloudForm key={provider} provider={provider} accounts={usable} {...rest} />}
    </Stack>
  );
}
