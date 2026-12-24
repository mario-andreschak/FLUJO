'use client';

import { useState } from 'react';
import { Box, TextField, Typography } from '@mui/material';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { DEFAULT_TEXT_CHARACTERS, MIN_TEXT_CHARACTERS, normalizeChatAttachmentSettings } from '@/shared/chatAttachments/limits';

/** Files of any size can be added to a chat (#1224); how much of a long text goes with the message is a choice. */
export default function ChatFilesSettings() {
  const { settings, updateSettings } = useStorage();
  const { t, formatNumber } = useI18n();
  const [draft, setDraft] = useState<string>();

  const commit = () => {
    if (draft === undefined) return;
    setDraft(undefined);
    const chosen = draft.trim() ? { maxTextCharacters: Number(draft) } : undefined;
    void updateSettings({ ...settings, chatAttachments: normalizeChatAttachmentSettings(chosen) });
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Typography variant="body2" color="text.secondary">{t('settings.chatFiles.intro')}</Typography>
      <TextField
        type="number"
        size="small"
        label={t('settings.chatFiles.maxText')}
        value={draft ?? settings.chatAttachments?.maxTextCharacters ?? ''}
        placeholder={t('settings.chatFiles.defaultPlaceholder')}
        onChange={event => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={event => { if (event.key === 'Enter') commit(); }}
        helperText={t('settings.chatFiles.maxTextHelp', { value: formatNumber(DEFAULT_TEXT_CHARACTERS) })}
        slotProps={{ htmlInput: { min: MIN_TEXT_CHARACTERS, 'data-testid': 'chat-files-maxTextCharacters' } }}
        sx={{ maxWidth: 480 }}
      />
    </Box>
  );
}
