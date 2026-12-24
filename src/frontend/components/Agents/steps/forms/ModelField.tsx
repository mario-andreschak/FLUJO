'use client';

import { MenuItem } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { resolveAutoNodeLabel } from '@/shared/utils/nodeLabel';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import { useAgentEditor, useStep } from '../editor';
import { withValues } from '../stepEdits';

const CONNECT = 'connect-an-ai';

/** Which AI does this step. Without one, or after it was deleted, it says so and offers the choice here. */
export default function ModelField({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, models, connectAi } = useAgentEditor();
  const { values, changeData } = useStep(step);
  const id = typeof values.boundModel === 'string' ? values.boundModel : '';
  const chosen = models?.find(model => model.id === id);
  const standIn = models && id && !chosen ? standInModel(models, agent.allowedModels) : undefined;

  const choose = (modelId: string) => {
    const model = models?.find(item => item.id === modelId);
    if (!model) return;
    changeData(data => withValues({
      ...data,
      label: resolveAutoNodeLabel({
        currentLabel: data.label, nameIsCustom: data.properties?.nameIsCustom === true, defaultLabel: 'Process Node',
        previousAutoLabel: chosen && nameOfModel(chosen), nextAutoLabel: nameOfModel(model),
      }),
    }, { boundModel: model.id, modelName: model.name, reasoningEffort: undefined }));
  };

  if (models && !models.length) {
    return (
      <Field
        label={t('agentEdit.model')}
        value=""
        placeholder={t('agentEdit.model.none')}
        error={t('agentEdit.model.needed')}
        slotProps={{ input: { readOnly: true, endAdornment: <QuietButton onClick={connectAi} sx={{ flexShrink: 0 }}>{t('agentEdit.model.connect')}</QuietButton> } }}
      />
    );
  }
  return (
    <Field
      select
      label={t('agentEdit.model')}
      value={chosen?.id ?? ''}
      error={models && !chosen ? standIn ? undefined : t('agentEdit.model.needed') : undefined}
      help={standIn && t('agentEdit.model.standIn', { name: nameOfModel(standIn) })}
      onChange={event => event.target.value === CONNECT ? connectAi() : choose(event.target.value)}
      slotProps={{ select: { displayEmpty: true, renderValue: () => chosen ? nameOfModel(chosen) : t(models ? 'agentEdit.model.choose' : 'common.loading') } }}
    >
      {models?.map(model => <MenuItem key={model.id} value={model.id} sx={{ whiteSpace: 'normal' }}>{nameOfModel(model)}</MenuItem>)}
      <MenuItem value={CONNECT} divider={false} sx={{ color: 'primary.main', whiteSpace: 'normal' }}>{t('agentEdit.model.another')}</MenuItem>
    </Field>
  );
}
