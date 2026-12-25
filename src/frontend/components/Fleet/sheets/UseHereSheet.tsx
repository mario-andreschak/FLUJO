'use client';

import { useEffect, useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { GrowingList, ItemRow, QuietButton, Section, Sheet, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { FleetDirectoryEntry, FleetMachineView, FleetProblem, FleetUseResult } from '@/shared/types/fleet';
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
    void fleetRequest<{ machines?: FleetDirectoryEntry[] }>(FLEET_API.directory, { timeoutMs: READ_TIMEOUT_MS }, translate.current).then((result) => {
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
  return { read, again: () => { setRead(null); setRound((value) => value + 1); } };
}

function Offers({ machine, page }: { machine: FleetMachineView; page: PageParts }) {
  const { t } = useI18n();
  const { machineId, name } = machine;
  const { actions } = page;
  const { read, again } = useOffers(machineId);
  const [added, setAdded] = useState<Record<string, FleetUseResult>>({});
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const keyOf = ({ kind, id }: Offer) => `use:${machineId}:${kind}:${id}`;

  const use = async (offer: Offer) => {
    setProblem(null);
    const result = await actions.run<FleetUseResult>(keyOf(offer), FLEET_API.machineUse(machineId), {
      method: 'POST', body: { kind: offer.kind, id: offer.id }, timeoutMs: USE_TIMEOUT_MS,
    });
    if (result.ok) setAdded((now) => ({ ...now, [keyOf(offer)]: result.data }));
    else setProblem(result.problem);
  };

  if (!read) return <Spinner />;
  if (read.problem) return <FleetProblemAlert problem={read.problem} onRetry={again} />;
  const { entry } = read;
  const sections = offerSections(entry?.offers);
  if (!entry?.offers || sections.every(({ offers }) => offers.length === 0)) {
    return <Typography>{t(entry?.state === 'sleeping' ? 'fleet.use.asleep' : 'fleet.use.nothing', { name })}</Typography>;
  }
  return (
    <Stack spacing={2.5}>
      <Typography color="textSecondary">{t('fleet.use.intro', { name })}</Typography>
      <Box aria-live="polite">{problem && <FleetProblemAlert problem={problem} />}</Box>
      {sections.map(({ kind, title, scope, offers }) => {
        const isAllowed = entry.scopesHeld.includes(scope);
        return (
          <Section key={kind} title={t(title)}>
            {!isAllowed && offers.length > 0 && <Typography color="textSecondary">{t(scope === 'tools' ? 'fleet.use.needTools' : 'fleet.use.needModels', { name })}</Typography>}
            {offers.length === 0 && <Typography color="textSecondary">{kind === 'models' ? t('fleet.use.noModels', { name }) : t('fleet.resources.empty')}</Typography>}
            <Box sx={{ mx: -1 }}>
              <GrowingList items={offers}>
                {(offer) => {
                  const result = added[keyOf(offer)];
                  return (
                    <li key={offer.id}>
                      <ItemRow
                        primary={offer.name}
                        secondary={offer.off ? t('fleet.use.toolOff') : offer.isDefault ? t('fleet.use.default') : undefined}
                        state={result && <StatusLabel state="done" label={t(result.updated ? 'fleet.use.updatedAs' : 'fleet.use.addedAs', { name: result.name })} />}
                        trailing={isAllowed && !result && (
                          <QuietButton size="small" disabled={actions.isPending(keyOf(offer))} aria-label={t('fleet.resources.useHereNamed', { name: offer.name })} onClick={() => { void use(offer); }}>
                            {t('fleet.resources.useHere')}
                          </QuietButton>
                        )}
                      />
                    </li>
                  );
                }}
              </GrowingList>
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
