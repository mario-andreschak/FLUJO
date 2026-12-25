'use client';

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Fold, ItemRow, MainButton, QuietButton, Sheet, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FleetCopyItem, FleetCopyRequest, FleetMachineView } from '@/shared/types/fleet';
import FleetProblemAlert from '../FleetProblemAlert';
import { openMachine, reserveWindow } from '../openMachine';
import type { PageParts } from '../page/pageParts';
import CopyPicker from './CopyPicker';
import CopyResults from './CopyResults';
import { copyTo, withNewer, type CopyAnswer } from './copyTo';
import { useLocalItems } from './localItems';
import SecretsPage from './SecretsPage';
import { secretsToSend, travelsAnything, withoutSecrets } from './secretsToSend';
import SheetButtons from './SheetButtons';

/** Where a person signs in to Antigravity and other AI logins on the other machine. */
const MODELS_PATH = '/models';

interface CopyFormProps {
  machines: readonly FleetMachineView[];
  page: Pick<PageParts, 'actions' | 'openWindow'>;
  /** What is chosen already when it opens. */
  initial?: readonly FleetCopyItem[];
  onClose: () => void;
}

const wentThere = (answer: CopyAnswer | undefined) => answer?.isWaiting || answer?.result !== undefined;

function CopyForm({ machines, page, initial = [], onClose }: CopyFormProps) {
  const { t, tp } = useI18n();
  const items = useLocalItems();
  const [chosen, setChosen] = useState<FleetCopyItem[]>([...initial]);
  const [withSecrets, setWithSecrets] = useState(false);
  const [withMemories, setWithMemories] = useState(true);
  const [isAsking, setIsAsking] = useState(false);
  const [answers, setAnswers] = useState<ReadonlyMap<string, CopyAnswer>>(new Map());
  const { actions, openWindow } = page;
  const only = machines.length === 1 ? machines[0] : undefined;
  const travel = secretsToSend(chosen, items);
  const change = (machineId: string, next: (before: CopyAnswer) => CopyAnswer) => setAnswers((all) => new Map(all).set(machineId, next(all.get(machineId) ?? {})));

  const sent = withSecrets ? chosen : withoutSecrets(chosen);
  const send = async (secrets: boolean, to = machines) => {
    setIsAsking(false);
    setWithSecrets(secrets);
    const ids = to.map(({ machineId }) => machineId);
    for (const id of ids) change(id, () => ({ isWaiting: true }));
    const request: FleetCopyRequest = { items: secrets ? chosen : withoutSecrets(chosen), withSecrets: secrets, ...(withMemories ? {} : { withMemories: false }) };
    await copyTo(ids, request, (id, answer) => change(id, () => answer), t);
  };
  const start = () => {
    if (withSecrets && travelsAnything(travel)) setIsAsking(true);
    else void send(withSecrets);
  };
  const replaceKey = (machineId: string) => `replace:${machineId}`;
  const replace = (machineId: string, item: FleetCopyItem) => actions.during([replaceKey(machineId)], () => copyTo(
    [machineId],
    { items: [item], withSecrets: false, replace: true },
    (id, { result, problem }) => change(id, (before) => ({ result: before.result && result ? withNewer(before.result, result) : before.result, problem })),
    t,
  ));
  const openKey = (machineId: string) => `${machineId}:${MODELS_PATH}`;
  const signIn = async (machineId: string) => {
    const problem = await openMachine(actions, openKey(machineId), machineId, reserveWindow(), openWindow, MODELS_PATH);
    change(machineId, (before) => ({ ...before, problem: problem ?? undefined }));
  };

  const outcomeOf = ({ machineId, name }: FleetMachineView) => {
    const { result, problem } = answers.get(machineId) ?? {};
    return (
      <Stack spacing={1.5}>
        {problem && <FleetProblemAlert dense={!only} problem={problem} onRetry={result ? undefined : () => { void send(withSecrets, machines.filter((machine) => machine.machineId === machineId)); }} />}
        {result && (
          <CopyResults
            result={result}
            items={items}
            machineName={name}
            onSignIn={() => { void signIn(machineId); }}
            isOpening={actions.isPending(openKey(machineId))}
            onReplace={(item) => { void replace(machineId, item); }}
            isReplacing={actions.isPending(replaceKey(machineId))}
          />
        )}
      </Stack>
    );
  };
  const rowOf = (machine: FleetMachineView) => {
    const { machineId, name } = machine;
    const answer = answers.get(machineId);
    if (!answer || answer.isWaiting) return <ItemRow key={machineId} primary={name} state={<StatusLabel state="working" label={t('fleet.copy.sending')} />} />;
    const isAllThere = !answer.problem && !answer.result?.problem;
    const isNowhere = !answer.result;
    return (
      <Fold
        key={machineId}
        defaultOpen={!isAllThere}
        title={(
          <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', columnGap: 1.5, color: 'text.primary' }}>
            {name}
            <StatusLabel state={isAllThere ? 'done' : isNowhere ? 'failed' : 'needs-you'} label={t(isAllThere ? 'fleet.copy.itemDone' : isNowhere ? 'machines.copy.notCopied' : 'machines.copy.partly')} />
          </Box>
        )}
      >
        {outcomeOf(machine)}
      </Fold>
    );
  };

  if (isAsking) return <SecretsPage names={machines.map(({ name }) => name)} travel={travel} onSend={() => { void send(true); }} onWithout={() => { void send(false); }} onBack={() => setIsAsking(false)} />;
  if (machines.some(({ machineId }) => wentThere(answers.get(machineId)))) {
    const isOnlyWaiting = only && answers.get(only.machineId)?.isWaiting;
    return (
      <Stack spacing={1.5}>
        <div role="status">{only && !isOnlyWaiting ? outcomeOf(only) : machines.map(rowOf)}</div>
        {sent.length < chosen.length && <Typography variant="body2" color="textSecondary">{t('fleet.copy.loginsStayed')}</Typography>}
        <SheetButtons><MainButton onClick={onClose}>{t('fleet.common.done')}</MainButton></SheetButtons>
      </Stack>
    );
  }
  return (
    <Stack spacing={1.5}>
      <Typography color="textSecondary">{t('fleet.copy.intro')}</Typography>
      <CopyPicker
        items={items}
        value={chosen}
        onChange={setChosen}
        withSecrets={withSecrets}
        onWithSecretsChange={setWithSecrets}
        withMemories={withMemories}
        onWithMemoriesChange={setWithMemories}
        signInThere={only && { name: only.name, open: () => { void signIn(only.machineId); }, busy: actions.isPending(openKey(only.machineId)) }}
      />
      {machines.map(({ machineId, name }) => {
        const problem = answers.get(machineId)?.problem;
        return problem && <FleetProblemAlert key={machineId} dense={!only} problem={problem} heading={only ? undefined : name} />;
      })}
      <SheetButtons>
        <MainButton disabled={chosen.length === 0} onClick={start}>{tp('fleet.copy.send', chosen.length)}</MainButton>
      </SheetButtons>
    </Stack>
  );
}

/** Copies what is here to one machine or several; each machine and each item answers on its own. */
export default function CopySheet({ isOpen, onClose, ...form }: CopyFormProps & { isOpen: boolean }) {
  const { t, tp } = useI18n();
  const { machines } = form;
  return (
    <Sheet open={isOpen} title={machines.length === 1 ? t('fleet.copy.title', { name: machines[0].name }) : tp('machines.several.copyTitle', machines.length)} onClose={onClose}>
      {isOpen && <CopyForm {...form} onClose={onClose} />}
    </Sheet>
  );
}
