'use client';

import { MenuItem, Switch } from '@mui/material';
import { useReading } from '@/frontend/hooks/useReading';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, NumberField, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { modelService } from '@/frontend/services/model';
import type { MCPSamplingPolicy } from '@/shared/types/mcp';
import { mcpAppsEnabled, mcpElicitationEnabled, mcpSkillsEnabled } from '@/shared/utils/mcpClientFeatures';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import type { AppConfig } from './appFacts';
import type { AppChanges } from './appsStore';

const loadModels = () => modelService.loadModels();

/** The AI an app may use for its own work, and how often. */
function Sampling({ policy, onChange }: { policy: MCPSamplingPolicy; onChange: (policy: MCPSamplingPolicy) => void }) {
  const { t } = useI18n();
  const { value: models = [] } = useReading('models', loadModels);
  useHasControl('sampling.modelId', 'sampling.maxCallsPerMinute');
  const isKnown = models.some(({ id }) => id === policy.modelId);
  return (
    <>
      <Field
        select
        name="samplingModel"
        label={t('apps.may.ai.which')}
        error={!isKnown && t(models.length ? 'apps.may.ai.choose' : 'apps.help.addAi')}
        value={isKnown ? policy.modelId : ''}
        onChange={event => onChange({ ...policy, modelId: event.target.value })}
      >
        {[...distinctModelNames(models)].map(([id, name]) => <MenuItem key={id} value={id}>{name}</MenuItem>)}
      </Field>
      <NumberField
        name="samplingCalls"
        label={t('apps.may.ai.often')}
        min={1}
        wrong={t('ui.wholeNumber')}
        placeholder="10"
        value={policy.maxCallsPerMinute}
        onNumber={often => onChange({ ...policy, maxCallsPerMinute: often === null ? undefined : Math.round(often) })}
      />
    </>
  );
}

/** What an app may do besides offering its tools. Every switch saves itself. */
export default function AppPermissions({ app, onChange }: { app: AppConfig; onChange: (changes: AppChanges) => void }) {
  const { t } = useI18n();
  useHasControl('elicitation.enabled', 'enableMcpApps', 'enableMcpSkills', 'sampling.enabled');
  const switches: { key: 'questions' | 'views' | 'skills' | 'ai'; isOn: boolean; change: (isOn: boolean) => AppChanges }[] = [
    { key: 'questions', isOn: mcpElicitationEnabled(app), change: enabled => ({ elicitation: { ...app.elicitation, enabled } }) },
    { key: 'views', isOn: mcpAppsEnabled(app), change: enableMcpApps => ({ enableMcpApps }) },
    { key: 'skills', isOn: mcpSkillsEnabled(app), change: enableMcpSkills => ({ enableMcpSkills }) },
    { key: 'ai', isOn: app.sampling?.enabled === true, change: enabled => ({ sampling: { ...app.sampling, enabled } }) },
  ];
  return (
    <>
      <div>
        {switches.map(({ key, isOn, change }) => (
          <SettingRow key={key} label={t(`apps.may.${key}`)} description={t(`apps.may.${key}.about`)}>
            {({ id, descriptionId }) => (
              <Switch
                checked={isOn}
                onChange={event => onChange(change(event.target.checked))}
                slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
              />
            )}
          </SettingRow>
        ))}
      </div>
      {app.sampling?.enabled && <Sampling policy={app.sampling} onChange={sampling => onChange({ sampling })} />}
    </>
  );
}
