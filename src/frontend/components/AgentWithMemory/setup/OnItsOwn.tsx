"use client";

import React from 'react';
import { Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import {
  PERSONA_AUTONOMY_LEVELS,
  PERSONA_INTERRUPTION_POLICIES,
  type PersonaSettingsOptions,
} from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import SavedChoice from '../SavedChoice';

const AVAILABILITY = ['idle', 'sleeping', 'disabled'] as const;

export default function OnItsOwn({ options }: { options: PersonaSettingsOptions | null }) {
  const { t } = useI18n();
  const { id, detail, change } = useAgentPage();
  const { autonomyLevel, interruptionPolicy, lifecycleState } = detail.persona;
  const availability = lifecycleState === 'sleeping' || lifecycleState === 'disabled' ? lifecycleState : 'idle';
  return (
    <Section title={t('agentPage.setup.onItsOwn')}>
      <SavedChoice
        field="learning"
        label={t('agentPage.setup.learning')}
        description={t('agentPage.setup.learningHelp')}
        stored={autonomyLevel}
        options={(options?.autonomyLevels ?? PERSONA_AUTONOMY_LEVELS).map((value) => ({ value, label: t(`agentPage.setup.learning.${value}`) }))}
        save={(value) => change(() => personasService.update(id, { autonomyLevel: value }))}
      />
      <SavedChoice
        field="new-work"
        label={t('agentPage.setup.newWork')}
        stored={interruptionPolicy}
        options={(options?.interruptionPolicies ?? PERSONA_INTERRUPTION_POLICIES).map((value) => ({ value, label: t(`agentPage.setup.newWork.${value}`) }))}
        save={(value) => change(() => personasService.update(id, { interruptionPolicy: value }))}
      />
      <SavedChoice
        field="available"
        label={t('agentPage.setup.available')}
        stored={availability}
        options={(options?.lifecycleStates ?? AVAILABILITY).map((value) => ({ value, label: t(`agentPage.setup.available.${value}`) }))}
        save={(value) => change(() => personasService.update(id, { lifecycleState: value }))}
      />
    </Section>
  );
}
