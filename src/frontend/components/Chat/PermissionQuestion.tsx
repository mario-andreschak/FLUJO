'use client';

import { Button, Paper, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PERMISSION_ANSWERS, type AgentCapability } from '@/shared/agentPermissions';

/** FLUJO asks whether this agent may do something on the person's computer; one click answers it. */
export default function PermissionQuestion({ permission, onAnswer }: {
  permission: AgentCapability;
  onAnswer?: (answer: string) => void;
}) {
  const { t } = useI18n();
  const answers = [
    ['no', 'text'],
    ['everyone', 'outlined'],
    ['agent', 'contained'],
  ] as const;
  return (
    <Paper role="group" aria-label={t(`chat.permission.${permission}`)} variant="outlined" sx={{ p: 2, mt: 2, borderColor: 'info.main', borderRadius: 2 }}>
      <Typography sx={{ fontWeight: 700 }}>{t(`chat.permission.${permission}`)}</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>{t(`chat.permission.${permission}Help`)}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'flex-end', mt: 2 }}>
        {answers.map(([answer, variant]) => (
          <Button key={answer} variant={variant} size="small" disabled={!onAnswer} onClick={() => onAnswer?.(PERMISSION_ANSWERS[answer])}>
            {t(`chat.permission.answer.${answer}`)}
          </Button>
        ))}
      </Stack>
    </Paper>
  );
}
