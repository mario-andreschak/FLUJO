'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import QuickChatDialog, { type QuickChatStartSelection } from '@/frontend/components/Chat/QuickChatDialog';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { navigateWorkspaceRoute } from '@/frontend/utils/workspaceNavigation';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Model } from '@/shared/types/model';
import { nameOfModel } from './modelOrder';

type NamedModel = Pick<Model, 'id' | 'name' | 'displayName'>;

/** An agent that starts with this AI and the apps the person picks. */
export default function MakeAgentDialog({ model, onClose }: { model: NamedModel; onClose: () => void }) {
  const { t } = useI18n();
  const router = useRouter();
  const [creationId] = useState(() => uuidv4());
  const create = async ({ flowName, servers, systemPrompt }: QuickChatStartSelection) => {
    if (!flowName) throw new Error(t('models.agent.invalidSelection'));
    const { flowId } = await flowService.createModelAgent({ creationId, modelId: model.id, name: flowName, servers, systemPrompt });
    onClose();
    navigateWorkspaceRoute(router, withWorkspaceUrl(magicLinkPath({ kind: 'flow-editor', id: flowId, extra: { authoringMode: 'advanced' } })));
  };
  return (
    <QuickChatDialog
      open
      onClose={onClose}
      onStart={create}
      initialModelId={model.id}
      lockModelSelection
      initialFlowName={t('aiModels.agentName', { name: nameOfModel(model) })}
      flowNameLabel={t('models.agent.nameLabel')}
      title={t('models.agent.title')}
      helpText={t('models.agent.help')}
      serversLabel={t('models.agent.connectedApps')}
      noServersText={t('models.agent.noApps')}
      submitLabel={t('models.agent.saveAndOpen')}
      submittingLabel={t('models.agent.saving')}
      connectedServersOnly
      selectApps
    />
  );
}
