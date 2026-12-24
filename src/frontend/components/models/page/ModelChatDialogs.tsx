'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { v4 as uuidv4 } from 'uuid';
import QuickChatDialog, { type QuickChatStartSelection } from '@/frontend/components/Chat/QuickChatDialog';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import { magicLinkPath, type MagicLinkTarget } from '@/frontend/utils/magicLink';
import { navigateWorkspaceRoute } from '@/frontend/utils/workspaceNavigation';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Model } from '@/shared/types/model';
import { nameOfModel } from './modelOrder';

type NamedModel = Pick<Model, 'id' | 'name' | 'displayName'>;

function useOpenTarget() {
  const router = useRouter();
  return (target: MagicLinkTarget) => navigateWorkspaceRoute(router, withWorkspaceUrl(magicLinkPath(target)));
}

/** A chat with this AI alone, without an agent. */
export function StartChatDialog({ model, onClose }: { model: NamedModel; onClose: () => void }) {
  const { t } = useI18n();
  const open = useOpenTarget();
  const start = async ({ modelId, servers, systemPrompt }: QuickChatStartSelection) => {
    const conversationId = uuidv4();
    const { flow } = await chatService.synthesizeQuickChat({ conversationId, modelId, servers, systemPrompt });
    const now = Date.now();
    const created = await chatService.createConversation({
      id: conversationId, title: t('chat.page.quickChat'), flowId: flow.id, flowSnapshot: flow, createdAt: now, updatedAt: now,
    });
    onClose();
    open({ kind: 'conversation', id: created.id });
  };
  return <QuickChatDialog open onClose={onClose} onStart={start} initialModelId={model.id} />;
}

/** An agent that starts with this AI and the apps the person picks. */
export function MakeAgentDialog({ model, onClose }: { model: NamedModel; onClose: () => void }) {
  const { t } = useI18n();
  const open = useOpenTarget();
  const [creationId] = useState(() => uuidv4());
  const create = async ({ flowName, servers, systemPrompt }: QuickChatStartSelection) => {
    if (!flowName) throw new Error(t('models.agent.invalidSelection'));
    const { flowId } = await flowService.createModelAgent({ creationId, modelId: model.id, name: flowName, servers, systemPrompt });
    onClose();
    open({ kind: 'flow-editor', id: flowId, extra: { authoringMode: 'advanced' } });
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
