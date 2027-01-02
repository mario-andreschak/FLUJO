'use client';

import { useEffect, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import Spinner from '@/frontend/components/shared/Spinner';
import { ItemRow, LongList, QuietButton, Section, Sheet, StatusLabel, UndoToast } from '@/frontend/components/ui';
import { connectionLine } from '@/frontend/components/models/page/modelFacts';
import { useDeletion } from '@/frontend/components/trash/useDeletion';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { appNameInWords } from '@/frontend/utils/shippedApps';
import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import { machineOfFleetModelId } from '@/shared/fleetModels';
import type { FleetDirectoryEntry, FleetMachineView, FleetProblem, FleetUsedHere, FleetUseResult } from '@/shared/types/fleet';
import { FLEET_API, fleetRequest, made } from '../api';
import FleetProblemAlert from '../FleetProblemAlert';
import type { PageParts } from '../page/pageParts';
import { offerSections, type Offer } from '../offers';

const READ_TIMEOUT_MS = 90_000;
const USE_TIMEOUT_MS = 60_000;

/** What a machine shares with this computer, or why it is not known. */
function useOffers(machineId: string) {
  const { t } = useI18n();
  const translate = useLatest(t);
  const [round, setRound] = useState(0);
  const [read, setRead] = useState<{ entry?: FleetDirectoryEntry; problem?: FleetProblem } | null>(null);
  useEffect(() => {
    let isCurrent = true;
    void fleetRequest<{ machines?: FleetDirectoryEntry[] }>(FLEET_API.directoryOf(machineId), { timeoutMs: READ_TIMEOUT_MS }, translate.current).then((result) => {
      if (!isCurrent) return;
      if (!result.ok) {
        setRead({ problem: result.problem });
        return;
      }
      const entry = result.data?.machines?.find((candidate) => candidate.machineId === machineId);
      const words = translate.current;
      setRead(entry
        ? { entry, problem: entry.problem }
        : { problem: made('NOT_LINKED', words('fleet.use.notListed'), { action: words('fleet.problem.tryAgainAction') }) });
    });
    return () => { isCurrent = false; };
  }, [machineId, round, translate]);
  const changeUsed = (change: (used: readonly FleetUsedHere[]) => FleetUsedHere[]) =>
    setRead((now) => (now?.entry ? { ...now, entry: { ...now.entry, usedHere: change(now.entry.usedHere) } } : now));
  const readAgain = () => setRound((value) => value + 1);
  return { read, changeUsed, readAgain, again: () => { setRead(null); readAgain(); } };
}

async function stopUsing(localId: string) {
  if (machineOfFleetModelId(localId)) {
    const { success, deleted, error = '' } = await modelService.deleteModel(localId);
    return success ? { deleted } : { error };
  }
  const answer = await mcpService.deleteServerConfig(localId);
  return answer.status === 'failed' ? { error: answer.error } : { deleted: answer.deleted };
}

function Offers({ machine, page }: { machine: FleetMachineView; page: PageParts }) {
  const { t } = useI18n();
  const { machineId, name } = machine;
  const { actions } = page;
  const { read, changeUsed, readAgain, again } = useOffers(machineId);
  const nameInWords = ({ kind, name: called }: Pick<Offer, 'kind' | 'name'>) => (kind === 'tool-server' ? appNameInWords(called, t) : called);
  const stopping = useDeletion<FleetUsedHere>({
    idOf: ({ localId }) => localId,
    nameOf: nameInWords,
    deleteOne: async (localId) => {
      const answer = await stopUsing(localId);
      if (answer.error === undefined) changeUsed((used) => used.filter((item) => item.localId !== localId));
      return answer;
    },
    failedText: t('fleet.use.stopFailed'),
    reload: () => undefined,
    onBack: readAgain,
  });
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const keyOf = ({ kind, id }: Offer) => `use:${machineId}:${kind}:${id}`;

  const use = async (offer: Offer) => {
    setProblem(null);
    const result = await actions.run<FleetUseResult>(keyOf(offer), FLEET_API.machineUse(machineId), {
      method: 'POST', body: { kind: offer.kind, id: offer.id }, timeoutMs: USE_TIMEOUT_MS,
    });
    if (result.ok) {
      const { localId, name: called } = result.data;
      changeUsed((used) => [...used, { kind: offer.kind, id: offer.callAs, offered: offer.name, localId, name: called }]);
    }
    else setProblem(result.problem);
  };

  if (!read) return <Spinner />;
  const { entry } = read;
  const isKnown = entry?.offers !== undefined;
  const sections = offerSections(entry?.offers, entry?.usedHere).filter(({ offers }) => isKnown || offers.length > 0);
  const hasNothing = sections.every(({ offers }) => offers.length === 0);
  return (
    <Stack spacing={2.5}>
      <UndoToast items={stopping.toasts} onDismiss={stopping.dismiss} />
      <Failed reason={stopping.failed?.reason} onClose={stopping.forgetFailure}>{stopping.failed?.text}</Failed>
      {read.problem ? <FleetProblemAlert problem={read.problem} onRetry={again} />
        : <Typography color="textSecondary">{t(isKnown && !hasNothing ? 'fleet.use.intro' : entry?.state === 'sleeping' ? 'fleet.use.asleep' : 'fleet.use.nothing', { name })}</Typography>}
      <Box aria-live="polite">{problem && <FleetProblemAlert problem={problem} />}</Box>
      {!hasNothing && sections.map(({ kind, title, scope, offers }) => {
        const isAllowed = entry!.scopesHeld.includes(scope);
        return (
          <Section key={kind} title={t(title)}>
            {!isAllowed && offers.length > 0 && <Typography color="textSecondary">{t(scope === 'tools' ? 'fleet.use.needTools' : 'fleet.use.needModels', { name })}</Typography>}
            {offers.length === 0 && <Typography color="textSecondary">{kind === 'models' ? t('fleet.use.noModels', { name }) : t('fleet.resources.empty')}</Typography>}
            <Box sx={{ mx: -1 }}>
              <LongList main items={offers} itemKey={({ id }) => id}>
                {(offer) => {
                  const { used } = offer;
                  const called = nameInWords(offer);
                  return (
                    <ItemRow
                      primary={called}
                      secondary={offer.off ? t('fleet.use.toolOff')
                        : offer.isDefault ? t('fleet.use.default')
                          : offer.payment && connectionLine({ kind: 'machine', name, payment: offer.payment }, { t })}
                      state={used && <StatusLabel state="done" label={t('fleet.use.usedAs', { name: nameInWords(used) })} />}
                      trailing={used ? (
                        <QuietButton size="small" disabled={stopping.leaving.has(used.localId)} aria-label={t('fleet.use.stopNamed', { name: called })} onClick={() => { void stopping.remove([used]); }}>
                          {t('fleet.use.stop')}
                        </QuietButton>
                      ) : isAllowed && (
                        <QuietButton size="small" disabled={actions.isPending(keyOf(offer))} aria-label={t('fleet.resources.useHereNamed', { name: called })} onClick={() => { void use(offer); }}>
                          {t('fleet.resources.useHere')}
                        </QuietButton>
                      )}
                    />
                  );
                }}
              </LongList>
            </Box>
          </Section>
        );
      })}
    </Stack>
  );
}

/** Makes the AI models, agents and apps of another machine usable here. The work still runs there. */
export default function UseHereSheet({ isOpen, machine, page, onClose }: { isOpen: boolean; machine: FleetMachineView; page: PageParts; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={isOpen} title={t('fleet.use.title', { name: machine.name })} onClose={onClose}>
      {isOpen && <Offers machine={machine} page={page} />}
    </Sheet>
  );
}
