'use client';

import { Alert, AlertTitle, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ResolveResult } from '@/frontend/services/packages';
import { nameOfPart, PART_NAMES, reasonOf, type AllParts } from './packageParts';

/** What the chosen parts need, so it is in the package too. */
export default function WhatComesAlong({ found: { resolved, mcp }, parts }: { found: ResolveResult; parts: AllParts | undefined }) {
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
      {!mcp.ok && (
        <Alert severity="error">
          <AlertTitle>{t('packages.wizard.localMcpTitle')}</AlertTitle>
          {mcp.errors.map(message => <div key={message}>{message}</div>)}
        </Alert>
      )}
      {resolved.autoAdded.length > 0 && (
        <Alert severity="info">
          <AlertTitle>{t('packages.wizard.autoDependencies')}</AlertTitle>
          {resolved.autoAdded.map(({ type, id, reason }) => <div key={`${type}:${id}`}>{t(PART_NAMES[type])}: {nameOfPart(parts, type, id)} ({why(reason)})</div>)}
        </Alert>
      )}
      {resolved.warnings.length > 0 && (
        <Alert severity="warning">
          <AlertTitle>{t('packages.wizard.warnings')}</AlertTitle>
          {resolved.warnings.map(message => <div key={message}>{message}</div>)}
        </Alert>
      )}
    </Stack>
  );
}
