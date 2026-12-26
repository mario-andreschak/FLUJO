'use client';

import { Alert, AlertTitle, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ResolveResult } from '@/frontend/services/packages';
import PackageNotes from './PackageNotes';
import { nameOfPart, PART_NAMES, reasonOf, type AllParts } from './packageParts';

/** What the chosen parts need, so it is in the package too. */
export default function WhatComesAlong({ found: { resolved }, parts }: { found: ResolveResult; parts: AllParts | undefined }) {
  const { t, tp } = useI18n();
  const why = (reason: string) => {
    const known = reasonOf(reason);
    return known ? t(known.key, { name: known.name }) : reason;
  };
  return (
    <Stack spacing={2}>
      <Typography>
        {t('packages.wizard.resolved', {
          flows: tp('agents.package.flows', resolved.flowIds.length),
          models: tp('agents.package.models', resolved.modelIds.length),
          servers: tp('agents.package.servers', resolved.mcpServerNames.length),
          planned: tp('agents.package.plannedExecutions', resolved.plannedExecutionIds.length),
        })}
      </Typography>
      {resolved.autoAdded.length > 0 && (
        <Alert severity="info">
          <AlertTitle>{t('packages.wizard.autoDependencies')}</AlertTitle>
          {resolved.autoAdded.map(({ type, id, reason }) => <div key={`${type}:${id}`}>{t(PART_NAMES[type])}: {nameOfPart(parts, type, id)} ({why(reason)})</div>)}
        </Alert>
      )}
      <PackageNotes notes={resolved.notes} />
    </Stack>
  );
}
