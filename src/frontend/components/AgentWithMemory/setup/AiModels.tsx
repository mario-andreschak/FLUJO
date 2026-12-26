"use client";

import React from 'react';
import { Stack } from '@mui/material';
import AiField from '@/frontend/components/Agents/AiField';
import { NO_AI, takeBackAis } from '@/frontend/components/Agents/steps/changeAis';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { useAgentPage } from '../AgentContext';
import { changeAiOfAgent } from '../agentAis';
import { useAgentAis } from '../useAgentAis';

/** Which AI the agent thinks with. Another one is given to all steps that use the same one now. */
export default function AiModels() {
  const { t, tp } = useI18n();
  const { id, act, offerUndo } = useAgentPage();
  const { models = [], used, readAgain } = useAgentAis();
  if (!used) return <AiField label={t('agentEdit.model')} models={undefined} value={undefined} onPick={() => undefined} disabled />;
  if (!used.size) return null;
  const change = (from: string, to: Model) => act(async () => {
    const changed = await changeAiOfAgent(id, from, to, models);
    await readAgain();
    if (changed.length > 0) offerUndo({ message: t('agentPage.setup.aiChanged'), run: () => takeBackAis(changed).then(readAgain) });
  });
  return (
    <Stack spacing={2.5}>
      {[...used].map(([ai, steps]) => (
        <AiField
          key={ai}
          label={t('agentEdit.model')}
          help={used.size > 1 ? tp('agentPage.setup.aiInSteps', steps) : undefined}
          error={ai === NO_AI ? t('agentEdit.model.needed') : undefined}
          models={models}
          value={ai || undefined}
          onPick={(model) => { if (model.id !== ai) void change(ai, model); }}
        />
      ))}
    </Stack>
  );
}
