'use client';

import { Box, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import {
  MCP_FOLDER_ACCESS,
  isMcpFolderAccess,
  mcpFolderAccessOf,
  type McpFolderAccess,
} from '@/shared/config/mcpFolderAccess';

const CHOICES: Record<McpFolderAccess, { label: TranslationKey; description: TranslationKey }> = {
  off: { label: 'settings.folderAccess.off', description: 'settings.folderAccess.offDescription' },
  auto: { label: 'settings.folderAccess.auto', description: 'settings.folderAccess.autoDescription' },
  always: { label: 'settings.folderAccess.always', description: 'settings.folderAccess.alwaysDescription' },
};

/** Which folders tool servers may use: Off, Auto (default) or Always (#1492). */
export default function FolderAccessSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const access = mcpFolderAccessOf(settings);

  const choose = (_event: React.MouseEvent<HTMLElement>, value: unknown) => {
    if (!isMcpFolderAccess(value) || value === access) return;
    void updateSettings({ ...settings, mcp: { ...settings.mcp, folderAccess: value } });
  };

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
      <Typography id="folder-access-label" variant="subtitle2">{t('settings.folderAccess.label')}</Typography>
      <ToggleButtonGroup
        exclusive
        color="primary"
        value={access}
        onChange={choose}
        aria-labelledby="folder-access-label"
        aria-describedby="folder-access-description folder-access-note"
        sx={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}
      >
        {MCP_FOLDER_ACCESS.map(value => (
          <ToggleButton key={value} value={value} sx={{ px: 2.5, textTransform: 'none' }}>
            {t(CHOICES[value].label)}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Typography id="folder-access-description" variant="body2">{t(CHOICES[access].description)}</Typography>
      <Typography id="folder-access-note" variant="body2" color="text.secondary">{t('settings.folderAccess.note')}</Typography>
    </Box>
  );
}
