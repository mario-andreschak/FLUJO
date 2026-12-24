"use client";

import React, { useState } from 'react';
import { Autocomplete, FormLabel, Stack, TextField, Typography } from '@mui/material';
import { Sheet, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { PERSONA_PRIORITIES, type PersonaWorkItem } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { taskStatus } from '../agentStatus';
import RecordLinks from '../RecordLinks';
import SavedChoice from '../SavedChoice';
import SavedField from '../SavedField';
import GoalItem from './GoalItem';
import { taskDeadlineFromInput, taskDeadlineInputValue } from './taskDeadline';
import { useTaskActions } from './useTaskActions';

function WaitsFor({ item }: { item: PersonaWorkItem }) {
  const { t } = useI18n();
  const { detail } = useAgentPage();
  const { save } = useTaskActions();
  const { value, change, flush, failure } = useSavedValue(item.dependencyIds, (dependencyIds) => save(item.id, { dependencyIds }));
  const others = detail.workItems.filter(({ id }) => id !== item.id);
  const inputId = `waits-for-${item.id}`;
  return (
    <div>
      <FormLabel htmlFor={inputId} sx={{ display: 'block', mb: 0.75, color: 'text.primary', fontWeight: 570 }}>{t('agentPage.task.first')}</FormLabel>
      <Autocomplete
        multiple
        id={inputId}
        options={others}
        value={others.filter(({ id }) => value.includes(id))}
        getOptionLabel={({ title }) => title}
        getOptionKey={({ id }) => id}
        isOptionEqualToValue={(option, chosen) => option.id === chosen.id}
        noOptionsText={t('agentPage.task.noOther')}
        onChange={(_event, chosen) => {
          change(chosen.map(({ id }) => id));
          flush();
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            error={Boolean(failure)}
            helperText={failure ? t('agentPage.notSavedYet') : t('agentPage.task.firstHelp')}
          />
        )}
      />
    </div>
  );
}

function TaskFields({ item }: { item: PersonaWorkItem }) {
  const { t } = useI18n();
  const { detail } = useAgentPage();
  const { save } = useTaskActions();
  const task = detail.presentation.tasks.find(({ id }) => id === item.id);
  const status = task ? taskStatus(task) : null;
  return (
    <Stack spacing={2.5}>
      {status ? <StatusLabel state={status.state} label={t(status.key)} /> : null}
      {task?.resultSummary ? <Typography sx={{ overflowWrap: 'anywhere' }}>{task.resultSummary}</Typography> : null}
      {task?.recordLinks?.length ? <Stack direction="row" sx={{ flexWrap: 'wrap' }}><RecordLinks links={task.recordLinks} /></Stack> : null}
      <SavedField
        label={t('agentPage.task.what')}
        stored={item.title}
        problem={(value) => (value.trim() ? undefined : t('agentPage.task.needsName'))}
        save={(value) => save(item.id, { title: value.trim() })}
      />
      <SavedField
        label={t('agentPage.task.about')}
        multiline
        minRows={3}
        stored={item.description ?? ''}
        save={(value) => save(item.id, { description: value.trim() || null })}
      />
      <SavedField
        label={t('agentPage.task.next')}
        stored={item.nextAction ?? ''}
        save={(value) => save(item.id, { nextAction: value.trim() || null })}
      />
      <SavedField
        label={t('agentPage.task.deadline')}
        type="date"
        stored={item.deadline ? taskDeadlineInputValue(item.deadline) : ''}
        save={(value) => save(item.id, { deadline: taskDeadlineFromInput(value) })}
      />
      <SavedChoice
        label={t('agentPage.priority')}
        stored={item.priority}
        options={PERSONA_PRIORITIES.map((value) => ({ value, label: t(`personas.priority.${value}`) }))}
        save={(priority) => save(item.id, { priority })}
      />
      <WaitsFor item={item} />
    </Stack>
  );
}

/** One task or goal beside the list. Every field saves by itself. */
export default function TaskSheet({ item, onClose }: { item: PersonaWorkItem | undefined; onClose: () => void }) {
  const [last, setLast] = useState(item);
  if (item && item !== last) setLast(item);
  const shown = item ?? last;
  return (
    <Sheet open={Boolean(item)} title={shown?.title ?? ''} onClose={onClose}>
      {!shown ? null : shown.goal ? <GoalItem key={shown.id} item={shown} /> : <TaskFields key={shown.id} item={shown} />}
    </Sheet>
  );
}
