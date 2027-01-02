"use client";

import React, { useMemo } from 'react';
import { CircularProgress, Stack, Typography } from '@mui/material';
import ToolChoices from '@/frontend/components/Agents/steps/forms/ToolChoices';
import ToolParameterPresetsEditor from '@/frontend/components/mcp/ToolParameterPresetsEditor';
import { nameOfApp, type AppConfig } from '@/frontend/components/mcp/page/appFacts';
import { viewsIn, type McpDiscoveredApp } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { QuietButton, Reason, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import { mcpService } from '@/frontend/services/mcp';
import { viewInWords } from '@/frontend/utils/shippedApps';
import type { PersonaAppChange } from '@/frontend/services/personas';
import { mcpAppsEnabled } from '@/shared/utils/mcpClientFeatures';
import type { PersonaAppGrant } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import NotSaved from '@/frontend/components/shared/NotSaved';

interface AppToolsProps {
  grant: PersonaAppGrant;
  app: AppConfig;
  save: (grantId: string, app: PersonaAppChange) => Promise<unknown>;
  /** Opens a view of the app for the person. */
  onOpen: (grant: PersonaAppGrant, view: McpDiscoveredApp) => void;
}

const filesOf = async (name: string) => (await mcpService.listServerResources(name)).resources;

function Tools({ grant, app, save, onOpen }: AppToolsProps) {
  const { t } = useI18n();
  const { id, change: changeAgent } = useAgentPage();
  const { tools, toolsServerName, isLoading, error, retryLoadTools } = useServerTools(app.name);
  const { value: files } = useReading(mcpAppsEnabled(app) && !isLoading && !error ? app.name : null, filesOf);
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
        <Typography component="div" role="alert"><Reason says={t('agentPage.apps.toolsFailed')}>{error}</Reason></Typography>
        <QuietButton onClick={retryLoadTools}>{t('ui.tryAgain')}</QuietButton>
      </Stack>
    );
  }
  if (isLoading || toolsServerName !== app.name) return <CircularProgress size={24} aria-label={t('agentPage.loading')} />;

  const enabled = value.enabledTools.filter((name) => names.includes(name));
  return (
    <Stack spacing={2}>
      {files && viewsIn(app.name, files, tools).map((view) => (
        <QuietButton key={view.uri} sx={{ alignSelf: 'flex-start' }} onClick={() => onOpen(grant, view)}>
          {t('agentPage.apps.open', { name: viewInWords(view, t).name })}
        </QuietButton>
      ))}
      <Typography color="textSecondary">{t('agentPage.apps.onlyThese')} {t('agentPage.apps.toolsHelp')}</Typography>
      {failure ? <NotSaved cause={failure} /> : null}
      <ToolChoices tools={tools} chosen={enabled} onChange={(enabledTools) => change({ ...value, enabledTools })} />
      <ToolParameterPresetsEditor
        tools={tools.filter(({ name }) => enabled.includes(name))}
        value={value.toolParameterPresets}
        onChange={(toolParameterPresets) => change({ ...value, toolParameterPresets })}
        workspaceRoots={app.roots}
        title={t('agentPage.apps.fixedValues')}
        description={t('agentPage.apps.fixedValuesHelp')}
      />
    </Stack>
  );
}

export default function AppTools({ grant, app, onClose, ...ways }: Partial<Pick<AppToolsProps, 'grant' | 'app'>> & Pick<AppToolsProps, 'save' | 'onOpen'> & {
  onClose: () => void;
}) {
  const { t } = useI18n();
  const shown = grant && app ? { grant, app } : null;
  return (
    <Sheet
      open={shown !== null}
      title={shown ? t('agentPage.apps.toolsOf', { name: nameOfApp(shown.app) }) : ''}
      onClose={onClose}
    >
      {shown ? <Tools key={shown.grant.id} {...shown} {...ways} /> : null}
    </Sheet>
  );
}
