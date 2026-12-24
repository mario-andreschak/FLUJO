'use client';

import { useState } from 'react';
import { Box, Link as MuiLink, Stack, Switch, Typography } from '@mui/material';
import Link from 'next/link';
import { Fold, QuietButton, Section, SettingRow, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { FLEET_SCOPES, type FleetMachineView, type FleetProblem, type FleetScope } from '@/shared/types/fleet';
import { FLEET_API } from '../api';
import { isBuilding } from '../creations';
import FleetProblemAlert from '../FleetProblemAlert';
import { SCOPE_HELP_KEYS, SCOPE_KEYS } from '../fleetText';
import type { Words } from './machineWords';
import type { PageParts } from './pageParts';

export function scopeText(scopes: readonly FleetScope[], { t, formatList }: Pick<Words, 't' | 'formatList'>): string {
  if (scopes.length === 0) return t('fleet.scope.none');
  if (FLEET_SCOPES.every((scope) => scopes.includes(scope))) return t('fleet.scope.all');
  return formatList(FLEET_SCOPES.filter((scope) => scopes.includes(scope)).map((scope) => t(SCOPE_KEYS[scope])));
}

/** What a linked machine may do here. Each switch saves by itself. */
function ScopeSwitches({ machine, page }: { machine: FleetMachineView; page: PageParts }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<readonly FleetScope[]>(machine.scopesGranted);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const key = `${machine.machineId}:scopes`;

  const choose = async (scope: FleetScope, isOn: boolean) => {
    const before = chosen;
    const scopesGranted = FLEET_SCOPES.filter((entry) => (entry === scope ? isOn : chosen.includes(entry)));
    setChosen(scopesGranted);
    setProblem(null);
    const result = await page.actions.run(key, FLEET_API.link(machine.machineId), { method: 'PATCH', body: { scopesGranted } });
    if (!result.ok) {
      setChosen(before);
      setProblem(result.problem);
      return;
    }
    await page.refresh();
  };

  return (
    <>
      {problem && <FleetProblemAlert dense problem={problem} heading={t('fleet.reach.notSaved')} />}
      {FLEET_SCOPES.map((scope) => (
        <SettingRow key={scope} label={t(SCOPE_KEYS[scope])} description={t(SCOPE_HELP_KEYS[scope])}>
          {({ id, descriptionId }) => (
            <Switch
              id={id}
              checked={chosen.includes(scope)}
              disabled={page.actions.isPending(key)}
              onChange={(event) => { void choose(scope, event.target.checked); }}
              slotProps={{ input: { 'aria-describedby': descriptionId } }}
            />
          )}
        </SettingRow>
      ))}
    </>
  );
}

function Summary({ children, onChange }: { children: string; onChange: () => void }) {
  const { t } = useI18n();
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{children}</Typography>
      <QuietButton size="small" sx={{ mr: -1, flexShrink: 0 }} onClick={onChange}>{t('machines.change')}</QuietButton>
    </Stack>
  );
}

export function WhatItMayDo({ machine, page }: { machine: FleetMachineView; page: PageParts }) {
  const words = useI18n();
  const { t } = words;
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Section title={t('machines.mayDo.title')}>
      <Summary onChange={() => setIsOpen(true)}>{scopeText(machine.scopesGranted, words)}</Summary>
      <Sheet open={isOpen} title={t('fleet.scopes.title', { name: machine.name })} onClose={() => setIsOpen(false)}>
        <ScopeSwitches machine={machine} page={page} />
      </Sheet>
    </Section>
  );
}

/** What this computer offers the linked machines, and what each of them may do. */
export function OthersMayUse({ page }: { page: PageParts }) {
  const words = useI18n();
  const { t, tp, formatList } = words;
  const { settings } = useStorage();
  const [isOpen, setIsOpen] = useState(false);
  const { thisMachine: { resources }, machines } = page;
  const linked = machines.filter((machine) => !isBuilding(machine));
  if (!resources) return null;
  const isAllowed = (scope: FleetScope) => linked.some(({ scopesGranted }) => scopesGranted.includes(scope));
  const sharesModels = settings.modelAccess?.directModelCalls !== false;
  const offers = [
    ...(isAllowed('models') ? [sharesModels ? tp('machines.offers.models', resources.models) : [], tp('machines.offers.agents', resources.agents)].flat() : []),
    ...(isAllowed('tools') ? [tp('machines.offers.apps', resources.tools)] : []),
  ];
  if (linked.length === 0) return null;
  return (
    <Section title={t('machines.offers.title')}>
      <Summary onChange={() => setIsOpen(true)}>{offers.length > 0 ? formatList(offers) : t('fleet.scope.none')}</Summary>
      <Sheet open={isOpen} title={t('machines.offers.title')} onClose={() => setIsOpen(false)}>
        <Stack spacing={1}>
          {linked.map((machine) => (
            <Box key={machine.machineId}>
              <Fold title={machine.name} defaultOpen={linked.length === 1}><ScopeSwitches machine={machine} page={page} /></Fold>
            </Box>
          ))}
          <Typography variant="body2" color="textSecondary">
            {t(sharesModels ? 'machines.offers.modelsOn' : 'machines.offers.modelsOff')}{' '}
            <MuiLink component={Link} href="/settings?section=modelAccess">{t('machines.offers.modelsWhere')}</MuiLink>
          </Typography>
        </Stack>
      </Sheet>
    </Section>
  );
}
