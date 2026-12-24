'use client';

import { useEffect, useState } from 'react';
import { Alert, Chip, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AgentCapability, AgentPermissionsView, AgentPermissionView } from '@/shared/agentPermissions';

/** What agents may do on this computer: use the browser and see the screen. */
export default function ComputerPermissions() {
  const { t } = useI18n();
  const [permissions, setPermissions] = useState<AgentPermissionsView | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/agent-permissions', { cache: 'no-store', signal: controller.signal })
      .then(async response => { if (response.ok) setPermissions(await response.json()); })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  if (!permissions) return null;

  const save = async (capability: AgentCapability, everyone: boolean, agents: string[]) => {
    const response = await fetch('/api/agent-permissions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capability, everyone, agents }),
    }).catch(() => null);
    setFailed(!response?.ok);
    if (response?.ok) setPermissions(await response.json());
  };

  const row = (capability: AgentCapability, permission: AgentPermissionView) => {
    const ids = permission.agents.map(agent => agent.id);
    const label = t(`mcp.computer.${capability}`);
    const reason = permission.setByAdministrator
      ? t(permission.setByAdministrator === 'on' ? 'mcp.computer.adminOn' : 'mcp.computer.adminOff')
      : permission.unavailable && t(`mcp.computer.${permission.unavailable}`);
    return (
      <Stack key={capability} direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 1, md: 3 }} sx={{ alignItems: { md: 'center' }, justifyContent: 'space-between' }}>
        <Stack sx={{ minWidth: 0, flex: 1 }}>
          <Typography sx={{ fontWeight: 600 }}>{label}</Typography>
          <Typography variant="body2" color="text.secondary">{reason || t(`mcp.computer.${capability}Help`)}</Typography>
          {!reason && !permission.everyone && permission.agents.length > 0 && (
            <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mt: 1 }}>
              <Typography variant="body2">{t('mcp.computer.allowed')}</Typography>
              {permission.agents.map(agent => (
                <Chip
                  key={agent.id}
                  size="small"
                  label={agent.name}
                  onDelete={() => void save(capability, false, ids.filter(id => id !== agent.id))}
                />
              ))}
            </Stack>
          )}
        </Stack>
        {!reason && (
          <TextField
            select
            size="small"
            value={permission.everyone ? 'everyone' : 'ask'}
            onChange={event => void save(capability, event.target.value === 'everyone', ids)}
            slotProps={{ htmlInput: { 'aria-label': label } }}
            sx={{ width: { xs: '100%', md: 280 } }}
          >
            <MenuItem value="ask">{t('mcp.computer.ask')}</MenuItem>
            <MenuItem value="everyone">{t('mcp.computer.everyone')}</MenuItem>
          </TextField>
        )}
      </Stack>
    );
  };

  return (
    <Paper component="section" aria-labelledby="computer-permissions" variant="outlined" sx={{ mx: { xs: 2, md: 3, lg: 4 }, mt: 3, p: 2, borderRadius: 3 }}>
      <Typography id="computer-permissions" variant="h6" component="h2" sx={{ mb: 1.5 }}>{t('mcp.computer.title')}</Typography>
      <Stack spacing={2}>
        {row('browser', permissions.browser)}
        {row('screen', permissions.screen)}
      </Stack>
      {failed && <Alert severity="error" sx={{ mt: 2 }}>{t('mcp.computer.saveFailed')}</Alert>}
    </Paper>
  );
}
