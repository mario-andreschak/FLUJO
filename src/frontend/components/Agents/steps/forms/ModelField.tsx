'use client';

import Link from 'next/link';
import { Link as TextLink } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, QuietButton } from '@/frontend/components/ui';
import { nameOfModel } from '@/frontend/components/models/page/modelOrder';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import type { FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { standInsOf } from '@/shared/types/model/standIn';
import { standInModel } from '@/utils/shared/flowModelReplacement';
import AiField from '../../AiField';
import { useAgentEditor, useStep } from '../editor';
import { withAi } from '../stepEdits';

/** What happens when the AI of a step cannot answer, with the way to change it. */
function WhenItCannot({ model }: { model: Model }) {
  const { t, formatList } = useI18n();
  const { agent, models = [] } = useAgentEditor();
  const names = standInsOf(model, models, agent.allowedModels).standIns.map(nameOfModel);
  return (
    <>
      {names.length === 0 && t('agentBuild.cannot.waits')}
      {names.length === 1 && t('agentBuild.cannot.one', { name: names[0] })}
      {names.length > 1 && t('agentBuild.cannot.several', { names: formatList(names) })}
      {' '}
      <TextLink component={Link} href={magicLinkPath({ kind: 'model', id: model.id })}>{t('agentBuild.cannot.change')}</TextLink>
    </>
  );
}

/** Which AI does this step. Without one, or after it was deleted, it says so and offers the choice here. */
export default function ModelField({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { agent, models, connectAi } = useAgentEditor();
  const { values, changeData } = useStep(step);
  useHasControl('properties.boundModel');
  const id = typeof values.boundModel === 'string' ? values.boundModel : '';
  const chosen = models?.find(model => model.id === id);
  const standIn = models && id && !chosen ? standInModel(models, agent.allowedModels) : undefined;

  if (models && !models.length) {
    return (
      <Field
        label={t('agentEdit.model')}
        value=""
        multiline
        placeholder={t('agentEdit.model.none')}
        error={t('agentEdit.model.needed')}
        slotProps={{ input: { readOnly: true, endAdornment: <QuietButton changes onClick={connectAi} sx={{ flexShrink: 0 }}>{t('agentEdit.model.connect')}</QuietButton> } }}
      />
    );
  }
  return (
    <AiField
      label={t('agentEdit.model')}
      models={models}
      value={chosen?.id}
      error={models && !chosen && !standIn ? t('agentEdit.model.needed') : undefined}
      help={chosen ? <WhenItCannot model={chosen} /> : standIn && t('agentEdit.model.standIn', { name: nameOfModel(standIn) })}
      onPick={model => changeData(data => withAi(data, model, chosen))}
      onConnect={connectAi}
    />
  );
}
