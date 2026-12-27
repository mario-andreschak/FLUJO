'use client';

import { useState } from 'react';
import { Alert, Chip, MenuItem, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { jsonOf } from '@/frontend/chat/setup/http';
import { isForbidden, Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AgentCapability, AgentPermissionsView, AgentPermissionView } from '@/shared/agentPermissions';

const read = async () => jsonOf<AgentPermissionsView>(await fetch('/api/agent-permissions', { cache: 'no-store' }));

/** What agents may do on this computer: use the browser and see the screen. */
export default function ComputerPermissions() {
  const { t } = useI18n();
  const permissions = useReading('permissions', read);
  const [failed, setFailed] = useState(false);

  const save = async (capability: AgentCapability, everyone: boolean, agents: string[]) => {
    const response = await fetch('/api/agent-permissions', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ capability, everyone, agents }),
    }).catch(() => null);
    setFailed(!response?.ok);
    if (response?.ok) permissions.show(await response.json());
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
          <Field
            isLabelHidden
            label={label}
            select
            size="small"
            value={permission.everyone ? 'everyone' : 'ask'}
            onChange={event => void save(capability, event.target.value === 'everyone', ids)}
            sx={{ width: { xs: '100%', md: 280 } }}
          >
            <MenuItem value="ask">{t('mcp.computer.ask')}</MenuItem>
            <MenuItem value="everyone">{t('mcp.computer.everyone')}</MenuItem>
          </Field>
        )}
      </Stack>
    );
  };

  return (
    <Stack spacing={2}>
      <Loaded from={permissions} failed={t(isForbidden(permissions) ? 'mcp.computer.notAllowed' : 'mcp.computer.notLoaded')}>
        {({ browser, screen }) => <>{row('browser', browser)}{row('screen', screen)}</>}
      </Loaded>
      {failed && <Alert severity="error">{t('mcp.computer.saveFailed')}</Alert>}
    </Stack>
  );
}
