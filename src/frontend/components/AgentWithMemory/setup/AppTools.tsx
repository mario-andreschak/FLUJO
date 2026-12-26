"use client";

import React, { useMemo } from 'react';
import { CircularProgress, Stack, Typography } from '@mui/material';
import ToolChoices from '@/frontend/components/Agents/steps/forms/ToolChoices';
import ToolParameterPresetsEditor from '@/frontend/components/mcp/ToolParameterPresetsEditor';
import type { McpServerDiscovery } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { QuietButton, Reason, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import type { PersonaAppChange } from '@/frontend/services/personas';
import type { PersonaAppGrant } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import NotSaved from '@/frontend/components/shared/NotSaved';

type SaveApp = (grantId: string, app: PersonaAppChange) => Promise<unknown>;

function Tools({ grant, server, save }: { grant: PersonaAppGrant; server: McpServerDiscovery; save: SaveApp }) {
  const { t } = useI18n();
  const { id, change: changeAgent } = useAgentPage();
  const { tools, toolsServerName, isLoading, error, retryLoadTools } = useServerTools(grant.mcpServerName);
  const names = useMemo(() => tools.map(({ name }) => name), [tools]);
  const stored = useMemo(() => ({
    enabledTools: grant.enabledTools ?? names,
    toolParameterPresets: grant.toolParameterPresets ?? {},
  }), [grant, names]);
  const { value, change, failure } = useSavedValue(`${id}/app/${grant.id}`, stored, (next, before) => (
    changeAgent(() => save(grant.id, { mcpServerName: grant.mcpServerName, ...next, before }))
  ));

  if (error) {
    return (
      <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
        <Typography role="alert">{t('agentPage.apps.toolsFailed')}</Typography>
        <Reason>{error}</Reason>
        <QuietButton onClick={retryLoadTools}>{t('ui.tryAgain')}</QuietButton>
      </Stack>
    );
  }
  if (isLoading || toolsServerName !== grant.mcpServerName) return <CircularProgress size={24} aria-label={t('agentPage.loading')} />;

  const enabled = value.enabledTools.filter((name) => names.includes(name));
  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('agentPage.apps.onlyThese')} {t('agentPage.apps.toolsHelp')}</Typography>
      {failure ? <NotSaved cause={failure} /> : null}
      <ToolChoices tools={tools} chosen={enabled} onChange={(enabledTools) => change({ ...value, enabledTools })} />
      <ToolParameterPresetsEditor
        tools={tools.filter(({ name }) => enabled.includes(name))}
        value={value.toolParameterPresets}
        onChange={(toolParameterPresets) => change({ ...value, toolParameterPresets })}
        workspaceRoots={server.config?.roots}
        title={t('agentPage.apps.fixedValues')}
        description={t('agentPage.apps.fixedValuesHelp')}
      />
    </Stack>
  );
}

export default function AppTools({ grant, server, save, onClose }: {
  grant?: PersonaAppGrant;
  server?: McpServerDiscovery;
  save: SaveApp;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const shown = grant && server ? { grant, server } : null;
  return (
    <Sheet
      open={shown !== null}
      title={shown ? t('agentPage.apps.toolsOf', { name: shown.server.config?.shownName || shown.server.name }) : ''}
      onClose={onClose}
    >
      {shown ? <Tools key={shown.grant.id} {...shown} save={save} /> : null}
    </Sheet>
  );
}
