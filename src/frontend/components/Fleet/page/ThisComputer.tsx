'use client';

import { useId, useRef, useState } from 'react';
import { Box, Stack } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { DetailsHead, Fold, MoreMenu } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import MachineChangesList from '@/frontend/components/MachineChanges/MachineChangesList';
import FleetProblemAlert from '../FleetProblemAlert';
import { CONTROL_KEYS } from '../fleetText';
import IntroductionSetting from '../IntroductionSetting';
import ReachSettings from '../ReachSettings';
import MachineSetup from './MachineSetup';
import { machineWhat } from './machineWords';
import { OthersMayUse } from './MayDo';
import NameField from './NameField';
import NeedsYou from './NeedsYou';
import type { PageParts } from './pageParts';
import { useMachineActions } from './useMachineActions';
import { useMachineResources } from './useMachineResources';
import WhatHappened from './WhatHappened';
import WorkingThere from './WorkingThere';

const GB = 1024 ** 3;

/** The computer FLUJO runs on: what works here, what others may use, how they reach it and what happened. */
export default function ThisComputer({ page, showsReach, onShowOnMap }: {
  page: PageParts;
  /** The person was sent here for how others reach this computer. */
  showsReach: boolean;
  onShowOnMap?: () => void;
}) {
  const words = useI18n();
  const { t, formatNumber } = words;
  const id = useId();
  const { thisMachine } = page;
  const [isNaming, setIsNaming] = useState(false);
  const [isSetup, setIsSetup] = useState(false);
  const reach = useRef<HTMLDivElement>(null);
  const actions = useMachineActions(thisMachine, page);
  const there = useMachineResources(thisMachine);
  const memory = there.resources?.memory;
  const inGb = (bytes: number) => formatNumber(bytes / GB, { maximumFractionDigits: 0 });
  const problem = actions.trouble?.problem ?? thisMachine.problem;

  return (
    <Stack component="section" aria-labelledby={id} data-machine={thisMachine.machineId} spacing={2.5}>
      {isNaming ? (
        <NameField
          name={thisMachine.name}
          isSaving={page.actions.isPending(`${thisMachine.machineId}:rename`)}
          onCancel={() => setIsNaming(false)}
          onSave={(name) => { void actions.rename(name).then((isSaved) => { if (isSaved) setIsNaming(false); }); }}
        />
      ) : (
        <DetailsHead
          id={id}
          name={t('machines.thisComputer')}
          about={[machineWhat(thisMachine, words), memory && t('machines.memoryFree', { free: inGb(memory.free), total: inGb(memory.total) })].filter(Boolean).join(' · ')}
          onSetup={() => setIsSetup(true)}
          menu={(
            <MoreMenu
              label={t('machines.more', { name: t('machines.thisComputer') })}
              items={[
                { key: 'name', label: t(CONTROL_KEYS.rename), onSelect: () => setIsNaming(true) },
                ...(onShowOnMap ? [{ key: 'map', label: t('machines.showOnMap'), onSelect: onShowOnMap, onlyLooks: true }] : []),
              ]}
            />
          )}
        />
      )}
      {isSetup && <MachineSetup machine={thisMachine} page={page} onClose={() => setIsSetup(false)} />}
      {problem && <FleetProblemAlert dense problem={problem} />}
      {page.isWaitingKnown ? (
        <>
          <NeedsYou chats={page.waitingOn(thisMachine.machineId)} />
          <WorkingThere machine={thisMachine} page={page} actions={actions} there={there} />
          <OthersMayUse page={page} />
          <MachineChangesList onNotice={page.say} />
          <WhatHappened page={page} />
          <Box key={String(showsReach)} ref={reach}>
            <Fold title={t('fleet.reach.title')} defaultOpen={showsReach}>
              <ReachSettings onShown={showsReach ? () => reach.current?.scrollIntoView({ block: 'start' }) : undefined} />
            </Fold>
            {page.machines.length > 0 && <IntroductionSetting />}
          </Box>
        </>
      ) : <Spinner className="after-a-second" />}
    </Stack>
  );
}
