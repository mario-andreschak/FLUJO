"use client";

import React, { useMemo } from 'react';
import { CircularProgress, Stack, Typography } from '@mui/material';
import MCPNodeToolList from '@/frontend/components/Flow/FlowManager/FlowBuilder/Modals/MCPNodeToolList';
import type { McpServerDiscovery } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import type { PersonaAppChange } from '@/frontend/services/personas';
import type { PersonaAppGrant } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { useSaveProblem } from '../useSaveProblem';

type SaveApp = (grantId: string, app: PersonaAppChange) => Promise<unknown>;

function Tools({ grant, server, save }: { grant: PersonaAppGrant; server: McpServerDiscovery; save: SaveApp }) {
  const { t } = useI18n();
  const { id, change: changeAgent } = useAgentPage();
  const saveProblem = useSaveProblem();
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
        <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{error}</Typography>
        <QuietButton onClick={retryLoadTools}>{t('ui.tryAgain')}</QuietButton>
      </Stack>
    );
  }
  if (isLoading || toolsServerName !== grant.mcpServerName) return <CircularProgress size={24} aria-label={t('agentPage.loading')} />;

  const enabled = value.enabledTools.filter((name) => names.includes(name));
  const setEnabled = (enabledTools: string[]) => change({ ...value, enabledTools });
  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('agentPage.apps.toolsHelp')}</Typography>
      {failure ? <Typography role="alert" color="error">{saveProblem(failure)}</Typography> : null}
      <MCPNodeToolList
        tools={tools}
        enabledTools={enabled}
        onToggle={(name) => setEnabled(enabled.includes(name) ? enabled.filter((other) => other !== name) : [...enabled, name])}
        onActivateAll={() => setEnabled(names)}
        onDeactivateAll={() => setEnabled([])}
        allowedToolsTitle={t('agentPage.apps.tools')}
        toolsHelp={t('agentPage.apps.onlyThese')}
        parameterPresets={value.toolParameterPresets}
        onParameterPresetsChange={(toolParameterPresets) => change({ ...value, toolParameterPresets })}
        parameterPresetsTitle={t('agentPage.apps.fixedValues')}
        parameterPresetsDescription={t('agentPage.apps.fixedValuesHelp')}
        workspaceRoots={server.config?.roots}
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
