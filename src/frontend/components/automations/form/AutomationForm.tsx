'use client';

import { useState } from 'react';
import { Alert, Stack } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Persona } from '@/shared/types/enduringAgent';
import type { TriggerConfig } from '@/shared/types/plannedExecution';
import TechnicalText from '../page/TechnicalText';
import { inputOf, missingIn, patchOf, suggestedName, type AutomationDraft } from './automationDraft';
import RulesPart from './RulesPart';
import { useMemoryAgent } from './useMemoryAgent';
import WhatPart, { useAgentChoices } from './WhatPart';
import WhenPart from './WhenPart';

/** One automation while a person fills it in. */
export interface AutomationWork {
  /** Known before it is saved, because its address for other programs holds it. */
  id: string;
  isSaved: boolean;
  draft: AutomationDraft;
}

export interface AutomationFormProps {
  work: AutomationWork;
  /** Missing until they are read. */
  flows?: readonly Flow[];
  withMemory: readonly Persona[];
  onWork: (work: AutomationWork) => void;
  onSaved: (id: string) => void;
  onCancel: () => void;
  /** Runs a change so that no answer from before it is shown. */
  write: <Answer>(send: () => Promise<Answer>) => Promise<Answer>;
}

const NO_FLOWS: readonly Flow[] = [];

export default function AutomationForm({ work, flows, withMemory, onWork, onSaved, onCancel, write }: AutomationFormProps) {
  const { t } = useI18n();
  const [filledIn, setFilledIn] = useState(work.draft);
  const [isAsked, setIsAsked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [refused, setRefused] = useState<string>();
  const known = flows ?? NO_FLOWS;
  const choices = useAgentChoices(known, withMemory);
  const memoryAgent = useMemoryAgent(filledIn.personaId);
  const skill = memoryAgent.skills?.find(({ key }) => key === filledIn.behaviorSlotKey);
  const draft = memoryAgent.skills ? { ...filledIn, flowId: skill?.isReady ? skill.flowId : '' } : filledIn;
  const agent = choices.find(({ id }) => id === (draft.personaId ?? draft.flowId))?.name;
  const name = draft.name.trim() || suggestedName(draft, agent) || t(`automations.form.when.${draft.trigger.type}`);
  const missing = missingIn(draft);

  const change = (changes: Partial<AutomationDraft>) => {
    const next = { ...filledIn, ...changes };
    setFilledIn(next);
    onWork({ ...work, draft: next });
  };
  const save = async () => {
    setIsAsked(true);
    if (missing) return;
    setIsSaving(true);
    setRefused(undefined);
    const answer = await write(() => work.isSaved
      ? plannedExecutionsService.update(work.id, patchOf(draft, name))
      : plannedExecutionsService.create({ ...inputOf(draft, name), id: work.id }));
    if (answer.success) return onSaved(answer.execution?.id ?? work.id);
    setIsSaving(false);
    setRefused(answer.error ?? '');
  };

  return (
    <Stack component="form" noValidate spacing={3} onSubmit={event => { event.preventDefault(); void save(); }}>
      <WhenPart
        trigger={draft.trigger}
        onChange={(trigger: TriggerConfig) => change({ trigger })}
        flows={known}
        automationId={work.id}
        isSaved={work.isSaved}
      />
      <WhatPart draft={draft} onChange={change} choices={choices} isLoading={!flows} memoryAgent={memoryAgent} />
      <RulesPart draft={draft} onChange={change} flows={known} />
      <Field label={t('automations.form.name')} placeholder={name} help={t('automations.form.nameHelp')} value={draft.name} onChange={({ target }) => change({ name: target.value })} />
      {isAsked && missing && <Alert severity="error">{t(`automations.form.missing.${missing}`)}</Alert>}
      {refused !== undefined && (
        <Alert severity="error">
          {t('automations.form.notSaved')}
          {refused && <TechnicalText>{refused}</TechnicalText>}
        </Alert>
      )}
      <Stack direction="row" spacing={1}>
        <MainButton type="submit" loading={isSaving}>{t('automations.form.save')}</MainButton>
        <QuietButton onClick={onCancel}>{t('common.cancel')}</QuietButton>
      </Stack>
    </Stack>
  );
}
