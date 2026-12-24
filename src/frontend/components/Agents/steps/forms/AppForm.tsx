'use client';

import { useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import ToolParameterPresetsEditor from '@/frontend/components/mcp/ToolParameterPresetsEditor';
import RootsManager from '@/frontend/components/mcp/MCPServerManager/Modals/ServerModal/tabs/ConfigureTab/RootsManager';
import { Field, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import { mcpService } from '@/frontend/services/mcp';
import type { FlowNode } from '@/shared/types/flow';
import { TOOL_CALL_TIMEOUT_INFINITE, type MCPToolParameterPresets } from '@/shared/types/mcp';
import { appLabel, useAgentEditor, useStep } from '../editor';
import { changeApp } from '../stepEdits';
import { NumberValue } from './parts';
import { toolsOfApp } from './StepApps';
import ToolChoices from './ToolChoices';

const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** What a step may do with one app. */
export default function AppForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { apps, change } = useAgentEditor();
  const { values, set } = useStep(step);
  const server = typeof values.boundServer === 'string' ? values.boundServer : '';
  const app = apps?.find(({ name }) => name === server);
  const [isStarting, setStarting] = useState(false);
  const { tools, isLoading, error, loadTools } = useServerTools(server && app && !app.disabled ? server : null);

  const choose = async (name: string) => {
    const chosen = apps?.find(item => item.name === name);
    if (!chosen) return;
    const found = await toolsOfApp(name);
    change(agent => changeApp(agent, step.id, { server: name, name: appLabel(chosen), tools: found }));
  };
  const start = async () => {
    setStarting(true);
    try {
      if (app?.disabled) await mcpService.updateServerConfig(app.name, { disabled: false });
      await mcpService.retryServer(server);
      await loadTools(true);
    } finally {
      setStarting(false);
    }
  };

  return (
    <Stack spacing={2.5}>
      {(!app || step.data.properties?.nameIsCustom) && (
        <Field select label={t('agentPage.app.which')} value={app ? server : ''} error={apps && !app ? t(server ? 'agentPage.app.gone' : 'agentPage.app.choose') : undefined} onChange={event => void choose(event.target.value)}>
          {apps?.map(item => <MenuItem key={item.name} value={item.name}>{appLabel(item)}</MenuItem>)}
        </Field>
      )}
      {app && (app.disabled || error) && (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          <StatusLabel state="needs-you" label={t(app.disabled ? 'agentPage.app.isOff' : 'agentPage.app.noTools')} detail={app.disabled ? undefined : error ?? undefined} />
          <QuietButton loading={isStarting} onClick={() => void start()}>{t(app.disabled ? 'agentPage.app.switchOn' : 'common.tryAgain')}</QuietButton>
        </Stack>
      )}
      {app && !app.disabled && !error && (isLoading && !tools.length
        ? <Typography color="textSecondary">{t('common.loading')}</Typography>
        : <ToolChoices tools={tools} chosen={strings(values.enabledTools)} onChange={enabledTools => set({ enabledTools })} />)}
    </Stack>
  );
}

export function AppOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const server = typeof values.boundServer === 'string' ? values.boundServer : '';
  const { tools } = useServerTools(server || null);
  const enabled = strings(values.enabledTools);
  const roots = strings(values.roots);
  const timeout = typeof values.toolTimeout === 'number' && values.toolTimeout !== TOOL_CALL_TIMEOUT_INFINITE ? values.toolTimeout : undefined;
  return (
    <Stack spacing={4}>
      <NumberValue
        label={t('agentPage.app.timeout')}
        help={t('agentPage.app.timeout.help')}
        wrong={t('agentPage.wholeNumber')}
        placeholder={t('agentPage.app.timeout.none')}
        value={timeout}
        onChange={seconds => set({ toolTimeout: seconds })}
      />
      <RootsManager roots={roots} onChange={next => set({ roots: next.length ? next : undefined })} />
      <ToolParameterPresetsEditor
        tools={tools.filter(({ name }) => enabled.includes(name))}
        value={values.toolParameterPresets as MCPToolParameterPresets | undefined}
        workspaceRoots={roots}
        title={t('agentPage.app.presets')}
        description={t('agentPage.app.presets.help')}
        onChange={next => set({ toolParameterPresets: Object.keys(next).length ? next : undefined })}
      />
    </Stack>
  );
}
