"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { PersonaWorkItem } from '@/shared/types/enduringAgent';
import { useThisAgent } from '../AgentContext';

interface NewTaskProps {
  onAdded: (task: PersonaWorkItem) => void;
  /** It is done right away instead of waiting in the list until somebody starts it. */
  isForNow?: boolean;
}

function NewTask({ onAdded, isForNow }: NewTaskProps) {
  const { t } = useI18n();
  const { id, change } = useThisAgent();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);

  const add = async () => {
    setAdding(true);
    setFailed(false);
    try {
      onAdded(await change(() => personasService.createWorkItem(id, {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        priority: 'normal',
        dependencyIds: [],
      })));
    } catch {
      setFailed(true);
      setAdding(false);
    }
  };

  return (
    <Stack
      component="form"
      spacing={2.5}
      onSubmit={(event: React.FormEvent) => {
        event.preventDefault();
        if (title.trim() && !adding) void add();
      }}
    >
      <Field autoFocus required label={t('agentPage.task.what')} value={title} onChange={({ target }) => setTitle(target.value)} />
      <Field multiline minRows={3} label={t('agentPage.task.about')} help={t(isForNow ? 'agentPage.task.forNowHelp' : 'agentPage.task.newHelp')} value={description} onChange={({ target }) => setDescription(target.value)} />
      {failed ? <Typography role="alert" color="error">{t('agentPage.failed')}</Typography> : null}
      <MainButton type="submit" loading={adding} disabled={!title.trim()} sx={{ alignSelf: 'flex-start' }}>
        {t(failed ? 'ui.tryAgain' : isForNow ? 'agentPage.task.start' : 'agentPage.task.add')}
      </MainButton>
    </Stack>
  );
}

/** Asks for the least that makes a task; the rest is filled in on the task itself, which saves by itself. */
export default function NewTaskSheet({ open, title, onClose, ...task }: NewTaskProps & { open: boolean; title?: string; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={title ?? t('agentPage.task.new')} onClose={onClose}>
      <NewTask {...task} />
    </Sheet>
  );
}
