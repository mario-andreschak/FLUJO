'use client';

import { useRef, useState } from 'react';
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
export function ScopeSwitches({ machine, page }: { machine: FleetMachineView; page: PageParts }) {
  const { t } = useI18n();
  const [saving, setSaving] = useState<readonly FleetScope[] | null>(null);
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const lastSave = useRef(Promise.resolve());
  const chosen = saving ?? machine.scopesGranted;

  const save = async (scopesGranted: readonly FleetScope[]) => {
    const result = await page.actions.run(`${machine.machineId}:scopes`, FLEET_API.link(machine.machineId), { method: 'PATCH', body: { scopesGranted } });
    if (!result.ok) setProblem(result.problem);
    else if (!(await page.refresh())) return;
    setSaving((now) => (now === scopesGranted ? null : now));
  };
  const choose = (scope: FleetScope, isOn: boolean) => {
    const scopesGranted = FLEET_SCOPES.filter((entry) => (entry === scope ? isOn : chosen.includes(entry)));
    setSaving(scopesGranted);
    setProblem(null);
    lastSave.current = lastSave.current.then(() => save(scopesGranted));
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
              onChange={(event) => choose(scope, event.target.checked)}
              slotProps={{ input: { 'aria-describedby': descriptionId } }}
            />
          )}
        </SettingRow>
      ))}
    </>
  );
}

function Summary({ children }: { children: string }) {
  return <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{children}</Typography>;
}

export function WhatItMayDo({ machine, page }: { machine: FleetMachineView; page: PageParts }) {
  const words = useI18n();
  const { t } = words;
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Section title={t('machines.mayDo.title')} action={<QuietButton onClick={() => setIsOpen(true)}>{t('machines.change')}</QuietButton>}>
      <Summary>{scopeText(machine.scopesGranted, words)}</Summary>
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
    isAllowed('models') && sharesModels && resources.models > 0 && tp('machines.offers.models', resources.models),
    isAllowed('models') && resources.agents > 0 && tp('machines.offers.agents', resources.agents),
    isAllowed('tools') && resources.tools > 0 && tp('machines.offers.apps', resources.tools),
  ].filter((offer) => offer !== false);
  if (linked.length === 0) return null;
  return (
    <Section title={t('machines.offers.title')} action={<QuietButton onClick={() => setIsOpen(true)}>{t('machines.change')}</QuietButton>}>
      <Summary>{offers.length > 0 ? formatList(offers) : t('fleet.scope.none')}</Summary>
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
