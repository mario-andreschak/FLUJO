'use client';

import { useCallback, useEffect, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { ItemRow, QuietButton, Sheet, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { localizeFlowIssue } from '@/frontend/i18n/flowValidation';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { FlowValidationIssue } from '@/utils/shared/flowValidation';
import { useAgentEditor } from '../steps/editor';
import { stepName } from '../steps/stepWords';
import { repairOf } from './repairs';
import { checkAgent } from './whatIsMissing';

/** Says what keeps the agent from working, with a button that repairs it or opens the step it is about. */
export default function CheckAgent({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { agent, agents, apps, open, changeWithUndo } = useAgentEditor();
  const latest = useLatest({ agent, agents });
  const [issues, setIssues] = useState<FlowValidationIssue[] | 'checking' | 'failed'>('checking');
  const check = useCallback(() => checkAgent(latest.current.agent, latest.current.agents).then(setIssues, () => setIssues('failed')), [latest]);
  useEffect(() => { void check(); }, [check]);
  const again = <QuietButton onClick={() => { setIssues('checking'); void check(); }} sx={{ alignSelf: 'flex-start' }}>{t('agentEdit.check.again')}</QuietButton>;

  return (
    <Sheet open title={t('agentEdit.check')} onClose={onClose}>
      <Stack spacing={1} role="status">
        {issues === 'checking' && <Spinner />}
        {issues === 'failed' && <Typography color="error">{t('agentEdit.check.failed')}</Typography>}
        {Array.isArray(issues) && issues.length === 0 && <StatusLabel state="done" label={t('agentEdit.check.fine')} />}
        {Array.isArray(issues) && issues.map((issue, index) => {
          const step = agent.nodes.find(({ id }) => id === issue.nodeId);
          const name = step && stepName(step, t, apps);
          const repair = step && repairOf(issue);
          const show = step && (() => { open(step.id); onClose(); });
          return (
            <ItemRow
              key={index}
              primary={localizeFlowIssue({ ...issue, nodeLabel: name }, t)}
              state={<StatusLabel state={issue.severity === 'error' ? 'failed' : 'needs-you'} label={t(`agentEdit.check.${issue.severity}`)} />}
              onSelect={show}
              repair={repair ? (
                <QuietButton changes onClick={() => {
                  changeWithUndo(current => repair.repair(current, step.id), name!, repair.says && t(repair.says));
                  onClose();
                }}>{t(repair.label)}</QuietButton>
              ) : show && <QuietButton onClick={show}>{t('agentBuild.check.open')}</QuietButton>}
            />
          );
        })}
        {issues !== 'checking' && again}
      </Stack>
    </Sheet>
  );
}
