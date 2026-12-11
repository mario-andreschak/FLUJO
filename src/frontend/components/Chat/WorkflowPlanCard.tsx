'use client';

import React, { useMemo, useState } from 'react';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { parseWorkflowScript } from '@/shared/workflowScript';

interface WorkflowPlanCardProps {
  toolCallId: string;
  argumentsJson: string;
  onApprove?: (toolCallId: string) => void;
  onReject?: (toolCallId: string) => void;
}

/**
 * Before the first workflow of a chat (#1706): its plan, read from the
 * script's `meta`, with "Run it", "Show script" and "No". It answers the same
 * approval request as any tool card.
 */
export default function WorkflowPlanCard({ toolCallId, argumentsJson, onApprove, onReject }: WorkflowPlanCardProps) {
  const { t } = useI18n();
  const [showScript, setShowScript] = useState(false);
  const { script, parsed } = useMemo(() => {
    let text = '';
    try {
      const args = JSON.parse(argumentsJson) as { script?: unknown };
      text = typeof args.script === 'string' ? args.script : '';
    } catch { /* an unreadable call shows its raw text */ }
    return { script: text || argumentsJson, parsed: parseWorkflowScript(text) };
  }, [argumentsJson]);
  const titleId = `workflow-plan-${toolCallId}`;
  return (
    <Paper variant="outlined" role="region" aria-labelledby={titleId} sx={{ p: 2, mb: 1, borderRadius: 2 }}>
      <Typography id={titleId} variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600 }}>
        <AccountTreeOutlinedIcon fontSize="small" aria-hidden />
        {parsed.ok ? t('chat.workflow.plan.title', { name: parsed.meta.name }) : t('chat.workflow.plan.titleUnnamed')}
      </Typography>
      {parsed.ok && parsed.meta.description && (
        <Typography variant="body2" sx={{ mt: 0.5 }}>{parsed.meta.description}</Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('chat.workflow.plan.help')}</Typography>
      {parsed.ok && (parsed.meta.phases?.length ?? 0) > 0 && (
        <Box component="ol" aria-label={t('chat.workflow.plan.phases')} sx={{ pl: 3, my: 1 }}>
          {parsed.meta.phases!.map((phase) => (
            <li key={phase.title}>
              <Typography variant="body2" component="span" sx={{ fontWeight: 600 }}>{phase.title}</Typography>
              {phase.detail && <Typography variant="body2" component="span" color="text.secondary">{` — ${phase.detail}`}</Typography>}
            </li>
          ))}
        </Box>
      )}
      {!parsed.ok && <Typography variant="body2" color="warning.main" sx={{ mt: 1 }}>{parsed.error}</Typography>}
      {showScript && (
        <Box component="pre" aria-label={t('chat.workflow.plan.script')} sx={{
          bgcolor: 'action.hover', p: 1, borderRadius: 1, overflow: 'auto', maxHeight: 320, fontSize: '0.75rem', whiteSpace: 'pre-wrap',
        }}>
          {script}
        </Box>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1.5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <Button size="small" onClick={() => setShowScript((value) => !value)} aria-expanded={showScript}>
          {showScript ? t('chat.workflow.plan.hideScript') : t('chat.workflow.plan.showScript')}
        </Button>
        <Button size="small" variant="outlined" color="error" onClick={() => onReject?.(toolCallId)} disabled={!onReject}>
          {t('chat.workflow.plan.no')}
        </Button>
        <Button size="small" variant="contained" onClick={() => onApprove?.(toolCallId)} disabled={!onApprove}>
          {t('chat.workflow.plan.run')}
        </Button>
      </Stack>
    </Paper>
  );
}
