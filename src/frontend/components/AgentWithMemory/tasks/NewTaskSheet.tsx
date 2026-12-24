"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Field, MainButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { useAgentPage } from '../AgentContext';

function NewTask({ onAdded }: { onAdded: (taskId: string) => void }) {
  const { t } = useI18n();
  const { id, change } = useAgentPage();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [adding, setAdding] = useState(false);
  const [failed, setFailed] = useState(false);

  const add = async () => {
    setAdding(true);
    setFailed(false);
    try {
      const created = await change(() => personasService.createWorkItem(id, {
        title: title.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        priority: 'normal',
        dependencyIds: [],
      }));
      onAdded(created.id);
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
      <Field multiline minRows={3} label={t('agentPage.task.about')} help={t('agentPage.task.newHelp')} value={description} onChange={({ target }) => setDescription(target.value)} />
      {failed ? <Typography role="alert" color="error">{t('agentPage.failed')}</Typography> : null}
      <MainButton type="submit" loading={adding} disabled={!title.trim()} sx={{ alignSelf: 'flex-start' }}>
        {t(failed ? 'ui.tryAgain' : 'agentPage.task.add')}
      </MainButton>
    </Stack>
  );
}

/** Asks for the least that makes a task; the rest is filled in on the task itself, which saves by itself. */
export default function NewTaskSheet({ open, onClose, onAdded }: {
  open: boolean;
  onClose: () => void;
  onAdded: (taskId: string) => void;
}) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={t('agentPage.task.new')} onClose={onClose}>
      <NewTask onAdded={onAdded} />
    </Sheet>
  );
}
