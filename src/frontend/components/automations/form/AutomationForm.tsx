'use client';

import { useRef, useState } from 'react';
import { Alert, Stack } from '@mui/material';
import AppsRounded from '@mui/icons-material/AppsRounded';
import ChatRounded from '@mui/icons-material/ChatRounded';
import DataObjectRounded from '@mui/icons-material/DataObjectRounded';
import FolderOpenRounded from '@mui/icons-material/FolderOpenRounded';
import LabelRounded from '@mui/icons-material/LabelRounded';
import RuleRounded from '@mui/icons-material/RuleRounded';
import ScheduleRounded from '@mui/icons-material/ScheduleRounded';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import OtherFields from '@/frontend/components/shared/setup/OtherFields';
import SetupWindow, { type SetupPart } from '@/frontend/components/shared/setup/SetupWindow';
import { Field, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService, type SaveAnswer } from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';
import type { PlannedExecution, TriggerConfig } from '@/shared/types/plannedExecution';
import type { Agents } from '../page/useAutomationNames';
import RunsWhileOpen from '../RunsWhileOpen';
import { changesOf, inputOf, isOver, missingIn, patchOf, savedAs, suggestedName, withSavedFields, type AutomationDraft } from './automationDraft';
import { automationFields } from './automationFields';
import GivenPart from './GivenPart';
import RulesPart from './RulesPart';
import { skillKeyOf, useMemoryAgent } from './useMemoryAgent';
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
  /** `false` while it goes away. */
  isOpen: boolean;
  /** The time zone of FLUJO's computer. */
  timezone?: string;
  save: (send: () => Promise<SaveAnswer>) => Promise<SaveAnswer>;
}

const NO_FLOWS: readonly never[] = [];

/** Where the person fills in what is missing. Everything else belongs to the start. */
const PART_OF: Partial<Record<string, string>> = { agent: 'what', condition: 'rules', checker: 'rules' };

/** A new or an existing automation in one window. */
export default function AutomationForm({ work, agents, onWork, onSaved, onCancel, isOpen, timezone, save }: AutomationFormProps) {
  const { t } = useI18n();
  const [opened] = useState(work);
  const [filledIn, setFilledIn] = useState(work.draft);
  const [isAsked, setIsAsked] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isFolderComing, setFolderComing] = useState(false);
  const [refused, setRefused] = useState<string>();
  const whatPart = useRef<HTMLDivElement>(null);
  const known = agents.flows ?? NO_FLOWS;
  const choices = useWorkerChoices(agents);
  const first = firstWorker(choices, agents, work.usualId);
  const started = !work.isSaved && first && !workerOf(filledIn) ? { ...filledIn, ...doneBy(first, filledIn) } : filledIn;
  const memoryAgent = useMemoryAgent(started.personaId);
  const skill = memoryAgent.skills?.find(({ key }) => key === skillKeyOf(started.behaviorSlotKey));
  const draft = memoryAgent.skills ? { ...started, flowId: skill?.isReady ? skill.flowId : '' } : started;
  const agent = choices.find(({ id }) => id === workerOf(draft)?.id)?.name;
  const name = draft.name.trim() || suggestedName(draft, agent) || t(`automations.form.when.${draft.trigger.type}`);
  const isAsking = workerOf(draft) ? Boolean(draft.personaId) && !memoryAgent.skills && !memoryAgent.isFailed : agents.isLooking;
  const [isTooLate, setIsTooLate] = useState(false);
  const missing = missingIn(draft) ?? (isTooLate ? 'past' as const : undefined);

  const change = (changes: Partial<AutomationDraft>) => {
    const next = { ...filledIn, ...changes };
    setFilledIn(next);
    setIsTooLate(false);
    onWork({ ...opened, draft: next, isChanged: true });
  };
  const send = async () => {
    if (work.isSaved && opened.source) return plannedExecutionsService.update(work.id, changesOf(draft, name, opened.source));
    const made = await plannedExecutionsService.create({ ...inputOf(draft, name, opened.source), id: work.id });
    // An earlier try arrived although its answer did not.
    return made.exists ? plannedExecutionsService.update(work.id, patchOf(draft, name)) : made;
  };
  const store = async () => {
    setIsSaving(true);
    setRefused(undefined);
    const answer = await save(send);
    if (answer.success) return onSaved(answer.execution?.id ?? work.id);
    setIsSaving(false);
    setRefused(answer.error ?? '');
  };
  const finish = () => {
    setIsAsked(true);
    if (missing === 'agent') whatPart.current?.querySelector('input')?.focus();
    if (missing) return PART_OF[missing] ?? 'when';
    if (isOver(draft, new Date(serverNow()), work.isSaved ? opened.source : undefined)) {
      setIsTooLate(true);
      return 'when';
    }
    void store();
    return undefined;
  };

  const parts: SetupPart[] = [
    {
      key: 'when',
      label: t('automations.form.when'),
      icon: <ScheduleRounded />,
      content: (
        <Stack spacing={3}>
          <WhenPart
            trigger={draft.trigger}
            onChange={(trigger: TriggerConfig) => change({ trigger })}
            flows={agents.flows}
            withMemory={agents.withMemory}
            automationId={work.id}
            isSaved={work.isSaved}
            timezone={timezone}
          />
          <RunsWhileOpen />
        </Stack>
      ),
    },
    {
      key: 'what',
      label: t('automations.form.what'),
      icon: <ChatRounded />,
      content: (
        <div ref={whatPart}>
          <WhatPart draft={draft} onChange={change} choices={choices} agents={agents} memoryAgent={memoryAgent} isMissing={isAsked && missing === 'agent'} />
        </div>
      ),
    },
    ...(draft.personaId ? [] : [{ key: 'given', label: t('setup.automation.given'), icon: <AppsRounded />, content: <GivenPart draft={draft} onChange={change} /> }]),
    { key: 'where', label: t('setup.automation.where'), icon: <FolderOpenRounded />, content: <WherePart draft={draft} worker={agent} onChange={change} onBusy={setFolderComing} /> },
    { key: 'rules', label: t('setup.automation.rules'), icon: <RuleRounded />, content: <RulesPart draft={draft} onChange={change} flows={known} /> },
    {
      key: 'name',
      label: t('automations.form.name'),
      icon: <LabelRounded />,
      content: <NamePart name={draft.name} suggested={name} onChange={next => change({ name: next })} />,
    },
    {
      key: 'other',
      label: t('setup.other'),
      icon: <DataObjectRounded />,
      content: <OtherFields saved={savedAs(draft, name, opened.source)} places={automationFields(draft.trigger.type)} onChange={changes => change(withSavedFields(draft, changes))} />,
    },
  ];

  return (
    <SetupWindow
      title={t(work.isSaved ? 'automations.form.change' : 'automations.page.add')}
      isOpen={isOpen}
      parts={parts}
      note={refused !== undefined && (
        <Alert severity="error">
          <Reason says={t('automations.form.notSaved')}>{refused}</Reason>
        </Alert>
      )}
      finish={{
        label: t(work.isSaved ? 'common.save' : 'common.create'),
        isNew: !work.isSaved,
        isBusy: isSaving || isAsking || isFolderComing,
        missing: missing && t(missing === 'past' ? 'automations.pause.over' : `automations.form.missing.${missing}`),
        onFinish: finish,
      }}
      onClose={onCancel}
    />
  );
}

function NamePart({ name, suggested, onChange }: { name: string; suggested: string; onChange: (name: string) => void }) {
  const { t } = useI18n();
  useHasControl('name');
  return <Field label={t('automations.form.name')} placeholder={suggested} help={t('automations.form.nameHelp')} value={name} onChange={({ target }) => onChange(target.value)} />;
}
