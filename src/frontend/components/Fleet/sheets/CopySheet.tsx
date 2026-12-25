'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetCopyItem, FleetCopyResult, FleetMachineView, FleetProblem } from '@/shared/types/fleet';
import { FLEET_API } from '../api';
import FleetProblemAlert from '../FleetProblemAlert';
import { openMachine, reserveWindow } from '../openMachine';
import type { PageParts } from '../page/pageParts';
import CopyPicker from './CopyPicker';
import CopyResults from './CopyResults';
import { useLocalItems } from './localItems';
import SecretsPage from './SecretsPage';
import { secretsToSend, travelsAnything, withoutSecrets } from './secretsToSend';
import SheetButtons from './SheetButtons';

const COPY_TIMEOUT_MS = 5 * 60_000;
/** Where a person signs in to Antigravity and other AI logins on the other machine. */
const MODELS_PATH = '/models';

interface CopyFormProps {
  machine: FleetMachineView;
  page: Pick<PageParts, 'actions' | 'openWindow'>;
  /** What is chosen already when it opens. */
  initial?: readonly FleetCopyItem[];
  onClose: () => void;
}

function CopyForm({ machine, page, initial = [], onClose }: CopyFormProps) {
  const { t, tp } = useI18n();
  const items = useLocalItems();
  const [chosen, setChosen] = useState<FleetCopyItem[]>([...initial]);
  const [withSecrets, setWithSecrets] = useState(false);
  const [withMemories, setWithMemories] = useState(true);
  const [isAsking, setIsAsking] = useState(false);
  const [result, setResult] = useState<(FleetCopyResult & { loginsStayed: boolean }) | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const { actions, openWindow } = page;
  const { machineId, name } = machine;
  const openKey = `${machineId}:${MODELS_PATH}`;
  const isBusy = actions.isPending('copy');
  const travel = secretsToSend(chosen, items);

  const send = async (secrets: boolean) => {
    setIsAsking(false);
    setWithSecrets(secrets);
    setProblem(null);
    const sending = secrets ? chosen : withoutSecrets(chosen);
    const answer = await actions.run<FleetCopyResult>('copy', FLEET_API.machineCopy(machineId), {
      method: 'POST', body: { items: sending, withSecrets: secrets, ...(withMemories ? {} : { withMemories: false }) }, timeoutMs: COPY_TIMEOUT_MS,
    });
    if (!answer.ok) {
      setProblem(answer.problem);
      return;
    }
    const results = Array.isArray(answer.data?.results) ? answer.data.results : [];
    setResult({ results, ...(answer.data?.problem ? { problem: answer.data.problem } : {}), loginsStayed: sending.length < chosen.length });
  };
  const start = () => {
    if (withSecrets && travelsAnything(travel)) setIsAsking(true);
    else void send(withSecrets);
  };
  const signIn = async () => setProblem(await openMachine(actions, openKey, machineId, reserveWindow(), openWindow, MODELS_PATH));

  if (isAsking) return <SecretsPage name={name} travel={travel} onSend={() => { void send(true); }} onWithout={() => { void send(false); }} onBack={() => setIsAsking(false)} />;
  return (
    <Stack spacing={1.5}>
      {result ? (
        <CopyResults result={result} items={items} machineName={name} onSignIn={() => { void signIn(); }} isOpening={actions.isPending(openKey)} />
      ) : (
        <>
          <Typography color="textSecondary">{t('fleet.copy.intro')}</Typography>
          <CopyPicker
            items={items}
            value={chosen}
            onChange={setChosen}
            withSecrets={withSecrets}
            onWithSecretsChange={setWithSecrets}
            withMemories={withMemories}
            onWithMemoriesChange={setWithMemories}
            signInThere={{ name, open: () => { void signIn(); }, busy: actions.isPending(openKey) }}
          />
        </>
      )}
      {problem && <FleetProblemAlert problem={problem} />}
      <SheetButtons>
        {result
          ? <MainButton onClick={onClose}>{t('fleet.common.done')}</MainButton>
          : <MainButton disabled={isBusy || chosen.length === 0} onClick={start}>{isBusy ? t('fleet.copy.sending') : tp('fleet.copy.send', chosen.length)}</MainButton>}
      </SheetButtons>
    </Stack>
  );
}

/** Copies what is here to another machine; each item answers on its own. */
export default function CopySheet({ isOpen, onClose, ...form }: CopyFormProps & { isOpen: boolean }) {
  const { t } = useI18n();
  return (
    <Sheet open={isOpen} title={t('fleet.copy.title', { name: form.machine.name })} onClose={onClose}>
      {isOpen && <CopyForm {...form} onClose={onClose} />}
    </Sheet>
  );
}
