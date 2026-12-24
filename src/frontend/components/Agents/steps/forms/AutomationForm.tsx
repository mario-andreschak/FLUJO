'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button, Stack, Typography } from '@mui/material';
import { describeTrigger } from '@/frontend/components/PlannedExecutions/triggerSummary';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/contexts/WorkspaceContext';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { FlowNode } from '@/shared/types/flow';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import { useStep } from '../editor';

/** An automation that starts this agent. It is set up on the page of the automations. */
export default function AutomationForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values } = useStep(step);
  const id = typeof values.executionId === 'string' ? values.executionId : undefined;
  const [found, setFound] = useState<{ id: string; automation?: PlannedExecution }>();
  useEffect(() => {
    if (!id) return;
    let isCurrent = true;
    void plannedExecutionsService.list().then(({ executions }) => {
      if (isCurrent) setFound({ id, automation: executions?.find(item => item.id === id) });
    });
    return () => { isCurrent = false; };
  }, [id]);
  const automation = found?.id === id ? found?.automation : undefined;
  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      <Typography color="textSecondary">
        {automation ? `${automation.name}: ${describeTrigger(automation.trigger, t)}` : t(id && !found ? 'common.loading' : 'agentPage.automation.none')}
      </Typography>
      <Button variant="outlined" component={Link} href={withWorkspaceUrl('/automation/triggers')}>{t('agentPage.automation.open')}</Button>
    </Stack>
  );
}
