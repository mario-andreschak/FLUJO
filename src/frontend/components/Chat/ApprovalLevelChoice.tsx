"use client";

import { Box, NativeSelect, TextField, Tooltip, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { APPROVAL_LEVELS, type ApprovalLevel } from '@/shared/types/approval';

/** When the agent of this chat asks before it uses a tool. `isInline` fits it into the row under the message box. */
export default function ApprovalLevelChoice({ level, onChange, disabled, isInline }: {
  level: ApprovalLevel;
  onChange: (level: ApprovalLevel) => void;
  disabled?: boolean;
  isInline?: boolean;
}) {
  const { t } = useI18n();
  const label = t('chat.box.level');
  const means = t(`chat.box.level.${level}.means`);
  const options = APPROVAL_LEVELS.map((one) => <option key={one} value={one}>{t(`chat.box.level.${one}`)}</option>);
  if (isInline) {
    return (
      <Tooltip disableInteractive describeChild title={means}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, ml: 1, mr: 'auto' }}>
          <Typography variant="caption" aria-hidden>{label}</Typography>
          <NativeSelect
            value={level}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value as ApprovalLevel)}
            inputProps={{ 'aria-label': label }}
            sx={{ '& select': { typography: 'caption' } }}
          >
            {options}
          </NativeSelect>
        </Box>
      </Tooltip>
    );
  }
  return (
    <TextField
      select
      size="small"
      label={label}
      value={level}
      disabled={disabled}
      helperText={means}
      onChange={(event) => onChange(event.target.value as ApprovalLevel)}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      sx={{ mt: 1, minWidth: 180, maxWidth: 320 }}
    >
      {options}
    </TextField>
  );
}
