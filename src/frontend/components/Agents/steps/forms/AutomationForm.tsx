'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Button, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { whenText } from '@/frontend/utils/automationText';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { shownServerName } from '@/frontend/utils/shownServerName';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor, useStep } from '../editor';

/** An automation that starts this agent. It is changed on the page of the automations. */
export default function AutomationForm({ step }: { step: FlowNode }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { agents = [], apps = [] } = useAgentEditor();
  const { values } = useStep(step);
  const [found, setFound] = useState<Awaited<ReturnType<typeof plannedExecutionsService.list>>>();
  useUpToDate(['automations'], () => plannedExecutionsService.list({ throwOnError: true }).then(setFound, () => false));
  const nameOf = (id: string) => found?.executions.find(({ execution }) => execution.id === id)?.execution.name;
  const automation = found?.executions.find(({ execution }) => execution.id === values.executionId)?.execution;
  const names = { agent: (id: string) => agents.find(agent => agent.id === id)?.name, automation: nameOf, app: (name: string) => shownServerName(apps, name), timezone: found?.timezone };
  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Typography color="textSecondary">
        {automation ? `${automation.name}: ${whenText(automation.trigger, i18n, names)}` : t(found ? 'agentEdit.automation.none' : 'common.loading')}
      </Typography>
      {automation && <Button variant="outlined" component={Link} href={magicLinkPath({ kind: 'automation', id: automation.id })}>{t('agentEdit.automation.open')}</Button>}
    </Stack>
  );
}
