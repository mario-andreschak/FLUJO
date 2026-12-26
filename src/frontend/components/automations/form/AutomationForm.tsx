'use client';

import { useRef, useState } from 'react';
import { Alert, Stack } from '@mui/material';
import { Field, MainButton, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService, type SaveAnswer } from '@/frontend/services/plannedExecutions';
import type { PlannedExecution, TriggerConfig } from '@/shared/types/plannedExecution';
import type { Agents } from '../page/useAutomationNames';
import RunsWhileOpen from '../RunsWhileOpen';
import { changesOf, inputOf, missingIn, patchOf, suggestedName, type AutomationDraft } from './automationDraft';
import GivenPart from './GivenPart';
import RulesPart from './RulesPart';
import { useMemoryAgent } from './useMemoryAgent';
import WhatPart, { doneBy, firstWorker, useWorkerChoices, workerOf } from './WhatPart';
import WhenPart from './WhenPart';
import WherePart from './WherePart';

/** One automation while a person fills it in. */
export interface AutomationWork {
  /** Known before it is saved, because its address for other programs holds it. */
  id: string;
  isSaved: boolean;
  /** The automation being changed or copied, as it was when the form opened. */
  source?: PlannedExecution;
  draft: AutomationDraft;
  /** Who answers a new chat, for a new automation. */
  usualId?: string;
  /** Holds something the person filled in and did not save. */
  isChanged?: boolean;
}

export interface AutomationFormProps {
  work: AutomationWork;
  agents: Agents;
  onWork: (work: AutomationWork) => void;
  onSaved: (id: string) => void;
  onCancel: () => void;
  /** The time zone of FLUJO's computer. */
  timezone?: string;
  /** Where an automation works that says nothing about it. */
  standardFolder?: string;
  save: (send: () => Promise<SaveAnswer>) => Promise<SaveAnswer>;
}

const NO_FLOWS: readonly never[] = [];

export default function AutomationForm({ work, agents, onWork, onSaved, onCancel, timezone, standardFolder, save }: AutomationFormProps) {
  const { t } = useI18n();
  const [opened] = useState(work);
  const [filledIn, setFilledIn] = useState(work.draft);
  const [isAsked, setIsAsked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [refused, setRefused] = useState<string>();
  const whatPart = useRef<HTMLDivElement>(null);
  const known = agents.flows ?? NO_FLOWS;
  const choices = useWorkerChoices(agents);
  const first = firstWorker(choices, agents, work.usualId);
  const started = !work.isSaved && first && !workerOf(filledIn) ? { ...filledIn, ...doneBy(first, filledIn) } : filledIn;
  const memoryAgent = useMemoryAgent(started.personaId);
  const skill = memoryAgent.skills?.find(({ key }) => key === started.behaviorSlotKey);
  const draft = memoryAgent.skills ? { ...started, flowId: skill?.isReady ? skill.flowId : '' } : started;
  const agent = choices.find(({ id }) => id === workerOf(draft)?.id)?.name;
  const name = draft.name.trim() || suggestedName(draft, agent) || t(`automations.form.when.${draft.trigger.type}`);
  const isAsking = workerOf(draft) ? Boolean(draft.personaId) && !memoryAgent.skills && !memoryAgent.isFailed : agents.isLooking;
  const missing = missingIn(draft);

  const change = (changes: Partial<AutomationDraft>) => {
    const next = { ...filledIn, ...changes };
    setFilledIn(next);
    onWork({ ...opened, draft: next, isChanged: true });
  };
  const send = async () => {
    if (work.isSaved && opened.source) return plannedExecutionsService.update(work.id, changesOf(draft, name, opened.source));
    const made = await plannedExecutionsService.create({ ...inputOf(draft, name, opened.source), id: work.id });
    // An earlier try arrived although its answer did not.
    return made.exists ? plannedExecutionsService.update(work.id, patchOf(draft, name)) : made;
  };
  const submit = async () => {
    setIsAsked(true);
    if (missing === 'agent') whatPart.current?.querySelector('input')?.focus();
    if (missing) return;
    setIsSaving(true);
    setRefused(undefined);
    const answer = await save(send);
    if (answer.success) return onSaved(answer.execution?.id ?? work.id);
    setIsSaving(false);
    setRefused(answer.error ?? '');
  };

  return (
    <Stack component="form" noValidate spacing={3} onSubmit={event => { event.preventDefault(); void submit(); }}>
      <WhenPart
        trigger={draft.trigger}
        onChange={(trigger: TriggerConfig) => change({ trigger })}
        flows={agents.flows}
        automationId={work.id}
        isSaved={work.isSaved}
        timezone={timezone}
      />
      <RunsWhileOpen />
      <div ref={whatPart}>
        <WhatPart draft={draft} onChange={change} choices={choices} agents={agents} memoryAgent={memoryAgent} isMissing={isAsked && missing === 'agent'} />
      </div>
      {!draft.personaId && <GivenPart draft={draft} onChange={change} />}
      <WherePart draft={draft} onChange={change} standardFolder={standardFolder} />
      <RulesPart draft={draft} onChange={change} flows={known} />
      <Field label={t('automations.form.name')} placeholder={name} help={t('automations.form.nameHelp')} value={draft.name} onChange={({ target }) => change({ name: target.value })} />
      {isAsked && missing && missing !== 'agent' && <Alert severity="error">{t(`automations.form.missing.${missing}`)}</Alert>}
      {refused !== undefined && (
        <Alert severity="error">
          <Reason says={t('automations.form.notSaved')}>{refused}</Reason>
        </Alert>
      )}
      <Stack direction="row" spacing={1}>
        <MainButton type="submit" loading={isSaving || isAsking}>{t('automations.form.save')}</MainButton>
        <QuietButton onClick={onCancel}>{t('common.cancel')}</QuietButton>
      </Stack>
    </Stack>
  );
}
