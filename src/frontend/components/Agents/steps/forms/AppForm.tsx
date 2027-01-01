'use client';

import { MenuItem, Stack, Typography } from '@mui/material';
import ToolParameterPresetsEditor from '@/frontend/components/mcp/ToolParameterPresetsEditor';
import RootsManager from '@/frontend/components/mcp/RootsManager';
import { useHasControl, useIsInSetup } from '@/frontend/components/shared/setup/controls';
import { Field, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import { mcpService } from '@/frontend/services/mcp';
import type { FlowNode } from '@/shared/types/flow';
import { TOOL_CALL_TIMEOUT_INFINITE, type MCPToolParameterPresets } from '@/shared/types/mcp';
import { mayUseTool } from '@/shared/utils/enabledTools';
import { appLabel, useAgentEditor, useStep } from '../editor';
import { changeApp } from '../stepEdits';
import { NumberValue, Toggle } from './parts';
import { useBringApp } from './StepApps';
import ToolChoices from './ToolChoices';

const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

/** What a step may do with one app. */
export default function AppForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { apps } = useAgentEditor();
  const bring = useBringApp();
  const { values, set } = useStep(step);
  const server = typeof values.boundServer === 'string' ? values.boundServer : '';
  const app = apps?.find(({ name }) => name === server);
  const starting = useDoing();
  const { tools, isLoading, error, loadTools } = useServerTools(server && app && !app.disabled ? server : null);

  const isInSetup = useIsInSetup();
  const chosen = strings(values.enabledTools);
  const showsTools = Boolean(app && !app.disabled && !error && tools.length);
  useHasControl('properties.boundServer', showsTools && chosen.every(name => tools.some(tool => tool.name === name)) && 'properties.enabledTools');

  const start = async () => {
    if (app?.disabled) {
      const saved = await mcpService.updateServerConfig(app.name, { disabled: false });
      if (!saved.success) throw new Error(saved.error);
    }
    await mcpService.retryServer(server);
    await loadTools(true);
  };

  return (
    <Stack spacing={2.5}>
      {(!app || Boolean(values.nameIsCustom) || isInSetup) && (
        <Field select label={t('agentEdit.app.which')} value={app ? server : ''} error={apps && !app ? t(server ? 'agentEdit.app.gone' : 'agentEdit.app.choose') : undefined} onChange={event => bring(event.target.value, (agent, chosen) => changeApp(agent, step.id, chosen))}>
          {apps?.map(item => <MenuItem key={item.name} value={item.name}>{appLabel(item)}</MenuItem>)}
        </Field>
      )}
      {app && (app.disabled || error) && (
        <Stack spacing={1} sx={{ alignItems: 'flex-start' }}>
          <StatusLabel state="needs-you" label={t(app.disabled ? 'agentEdit.app.isOff' : 'agentEdit.app.noTools')} detail={app.disabled ? undefined : error ?? undefined} />
          <Failed reason={starting.failed}>{t('agentEdit.app.notStarted')}</Failed>
          <QuietButton changes loading={starting.isBusy} onClick={() => void starting.run(start)}>{t(app.disabled ? 'agentEdit.app.switchOn' : 'common.tryAgain')}</QuietButton>
        </Stack>
      )}
      {app && !app.disabled && !error && (isLoading && !tools.length
        ? <Typography color="textSecondary">{t('common.loading')}</Typography>
        : <ToolChoices tools={tools} chosen={Array.isArray(values.enabledTools) ? chosen : tools.map(({ name }) => name)} onChange={enabledTools => set({ enabledTools })} />)}
    </Stack>
  );
}

export function AppOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  const server = typeof values.boundServer === 'string' ? values.boundServer : '';
  const { tools } = useServerTools(server || null);
  const roots = strings(values.roots);
  const usable = tools.filter(({ name }) => mayUseTool(values.enabledTools, name));
  const isPreset = typeof values.toolParameterPresets === 'object' && values.toolParameterPresets !== null ? Object.keys(values.toolParameterPresets) : [];
  useHasControl(
    'properties.toolTimeout', 'properties.roots',
    !(Array.isArray(values.enabledResources) && values.enabledResources.length > 0) && 'properties.enabledResources',
    isPreset.every(name => usable.some(tool => tool.name === name)) && 'properties.toolParameterPresets',
  );
  const timeout = typeof values.toolTimeout === 'number' && values.toolTimeout !== TOOL_CALL_TIMEOUT_INFINITE ? values.toolTimeout : undefined;
  return (
    <Stack spacing={4}>
      <NumberValue
        label={t('agentEdit.app.timeout')}
        help={t('agentEdit.app.timeout.help')}
        wrong={t('agentEdit.wholeNumber')}
        placeholder={t('agentEdit.app.timeout.none')}
        value={timeout}
        onChange={seconds => set({ toolTimeout: seconds })}
      />
      <Toggle
        label={t('agentStep.app.files')}
        help={t('agentStep.app.files.help')}
        checked={!Array.isArray(values.enabledResources) || values.enabledResources.length > 0}
        onChange={isOn => set({ enabledResources: isOn ? undefined : [] })}
      />
      <RootsManager roots={roots} onChange={next => set({ roots: next.length ? next : undefined })} />
      <ToolParameterPresetsEditor
        tools={usable}
        value={values.toolParameterPresets as MCPToolParameterPresets | undefined}
        workspaceRoots={roots}
        title={t('agentEdit.app.presets')}
        description={t('agentEdit.app.presets.help')}
        onChange={next => set({ toolParameterPresets: Object.keys(next).length ? next : undefined })}
      />
    </Stack>
  );
}
