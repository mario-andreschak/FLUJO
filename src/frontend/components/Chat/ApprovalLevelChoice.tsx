"use client";

import { TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { APPROVAL_LEVELS, type ApprovalLevel } from '@/shared/types/approval';

/** When the agent of this chat asks before it uses a tool. */
export default function ApprovalLevelChoice({ level, onChange, disabled }: {
  level: ApprovalLevel;
  onChange: (level: ApprovalLevel) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <TextField
      select
      size="small"
      label={t('chat.box.level')}
      value={level}
      disabled={disabled}
      helperText={t(`chat.box.level.${level}.means`)}
      onChange={(event) => onChange(event.target.value as ApprovalLevel)}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      sx={{ minWidth: 180, maxWidth: 320 }}
    >
      {APPROVAL_LEVELS.map((one) => <option key={one} value={one}>{t(`chat.box.level.${one}`)}</option>)}
    </TextField>
  );
}
