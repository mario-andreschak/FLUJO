'use client';

import { useEffect, useState } from 'react';
import { Alert, Box, Divider, FormControl, FormControlLabel, InputLabel, MenuItem, Select, Stack, Switch, Typography } from '@mui/material';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { DEFAULT_IDLE_CLOSE_MINUTES, IDLE_CLOSE_CHOICES } from '@/shared/config/mcpIdleClose';
import { shownServerName } from '@/frontend/utils/shownServerName';

interface ServerEntry { name: string; shownName?: string; alwaysOn?: boolean; disabled?: boolean }

/** How tool servers start, when unused ones close, and which stay running. */
export default function McpStartupSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const [servers, setServers] = useState<ServerEntry[]>([]);
  const [failed, setFailed] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    mcpService.loadServerConfigs().then((configs: unknown) => {
      if (!cancelled && Array.isArray(configs)) setServers((configs as ServerEntry[]).filter(server => !server.disabled));
    });
    return () => { cancelled = true; };
  }, []);

  const setAlwaysOn = async (name: string, alwaysOn: boolean) => {
    setFailed(undefined);
    setServers(current => current.map(server => (server.name === name ? { ...server, alwaysOn } : server)));
    const result = await mcpService.updateServerConfig(name, { alwaysOn });
    if (!('success' in result && result.success)) {
      setServers(current => current.map(server => (server.name === name ? { ...server, alwaysOn: !alwaysOn } : server)));
      setFailed(name);
    }
  };

  const idleCloseMinutes = settings.mcp?.idleCloseMinutes ?? DEFAULT_IDLE_CLOSE_MINUTES;
  const idleCloseChoices: number[] = (IDLE_CLOSE_CHOICES as readonly number[]).includes(idleCloseMinutes)
    ? [...IDLE_CLOSE_CHOICES]
    : [idleCloseMinutes, ...IDLE_CLOSE_CHOICES];

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <FormControl component="fieldset">
        <FormControlLabel
          control={
            <Switch
              checked={settings.mcp?.lazyStart === true}
              onChange={(event) => updateSettings({ ...settings, mcp: { ...settings.mcp, lazyStart: event.target.checked } })}
            />
          }
          label={t('settings.mcpStartup.lazyLabel')}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {t('settings.mcpStartup.lazyDescription')}
        </Typography>
      </FormControl>

      <FormControl sx={{ maxWidth: 320 }} size="small">
        <InputLabel id="mcp-idle-close-label">{t('settings.mcpStartup.idleCloseLabel')}</InputLabel>
        <Select
          labelId="mcp-idle-close-label"
          label={t('settings.mcpStartup.idleCloseLabel')}
          value={idleCloseMinutes}
          onChange={(event) => updateSettings({ ...settings, mcp: { ...settings.mcp, idleCloseMinutes: Number(event.target.value) } })}
        >
          {idleCloseChoices.map(minutes => (
            <MenuItem key={minutes} value={minutes}>
              {minutes === 0 ? t('settings.mcpStartup.idleCloseNever') : t('settings.mcpStartup.idleCloseMinutes', { minutes })}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      <Typography variant="body2" color="text.secondary" sx={{ mt: -1 }}>
        {t('settings.mcpStartup.idleCloseDescription')}
      </Typography>

      <Divider />
      <Typography variant="subtitle2">{t('settings.mcpStartup.alwaysOnTitle')}</Typography>
      <Typography variant="body2" color="text.secondary">{t('settings.mcpStartup.alwaysOnDescription')}</Typography>
      {servers.length === 0 ? (
        <Typography variant="body2" color="text.secondary">{t('settings.mcpStartup.noServers')}</Typography>
      ) : (
        <Stack spacing={0.5}>
          {servers.map(server => (
            <FormControlLabel
              key={server.name}
              control={<Switch size="small" checked={server.alwaysOn === true} onChange={(event) => void setAlwaysOn(server.name, event.target.checked)} />}
              label={server.shownName || server.name}
            />
          ))}
        </Stack>
      )}
      {failed && <Alert severity="error">{t('settings.mcpStartup.saveFailed', { server: shownServerName(servers, failed) })}</Alert>}
    </Box>
  );
}
