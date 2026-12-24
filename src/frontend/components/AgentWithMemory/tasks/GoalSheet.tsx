"use client";

import React, { useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { MenuItem, Stack, Switch, Typography } from '@mui/material';
import { Field, Fold, MainButton, SettingRow, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import {
  PERSONA_PRIORITIES,
  type CreatePersonaWorkItemInput,
  type PersonaPriority,
  type PersonaWorkItem,
} from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import { dailyLimitProblem, pauseProblem, sessionLimitProblem } from './goalLimits';

const EMPTY = {
  title: '', context: '', priority: 'normal' as PersonaPriority, ongoing: true,
  criteria: '', pause: '900', perDay: '48', atMost: '',
};

/** What was sent, under an id of its own: a lost answer is asked for again instead of giving the goal twice. */
interface Attempt {
  input: Omit<CreatePersonaWorkItemInput, 'personaId'> & { id: string };
  startKey: string;
  created?: PersonaWorkItem;
}

const wasRefused = (cause: unknown) => {
  const status = cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined;
  return typeof status === 'number' && [400, 401, 403, 404, 422].includes(status);
};

function GoalForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { id: agentId, change } = useAgentPage();
  const [form, setForm] = useState(EMPTY);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<'refused' | 'unsure' | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const set = (part: Partial<typeof EMPTY>) => setForm((current) => ({ ...current, ...part }));
  const text = (key: 'title' | 'context' | 'criteria' | 'pause' | 'perDay' | 'atMost') => ({
    value: form[key],
    disabled: sending || failure === 'unsure',
    onChange: ({ target }: { target: { value: string } }) => set({ [key]: target.value }),
  });
  const problems = {
    pause: pauseProblem(form.pause, t),
    perDay: dailyLimitProblem(form.perDay, t),
    atMost: sessionLimitProblem(form.atMost, t),
  };
  const ready = Boolean(form.title.trim()) && (!form.ongoing || !Object.values(problems).some(Boolean));

  const give = async () => {
    const criteria = form.criteria.trim();
    const request = attempt.current ??= {
      startKey: uuidv4(),
      input: {
        id: `work_${uuidv4().replaceAll('-', '')}`,
        title: form.title.trim(),
        ...(form.context.trim() ? { description: form.context.trim() } : {}),
        priority: form.priority,
        dependencyIds: [],
        ...(form.ongoing ? {
          goal: {
            successCriteria: criteria || t('personas.goal.ongoingCriteria'),
            completionPolicy: criteria ? 'success_criteria' as const : 'until_stopped' as const,
            continuationIntervalMs: Number(form.pause) * 1_000,
            ...(form.atMost ? { maxRounds: Number(form.atMost) } : {}),
            ...(form.perDay ? { maxRoundsPerDay: Number(form.perDay) } : {}),
          },
        } : {}),
      },
    };
    setSending(true);
    try {
      await change(async () => {
        request.created ??= await personasService.createWorkItem(agentId, request.input).catch(async (cause) => {
          if (wasRefused(cause)) throw cause;
          return personasService.getWorkItem(agentId, request.input.id).catch(() => { throw cause; });
        });
        if (!request.input.goal) {
          await personasService.assignWorkItem(agentId, request.created.id, {
            expectedUpdatedAt: request.created.updatedAt,
            idempotencyKey: request.startKey,
          });
        }
      });
      onDone();
    } catch (cause) {
      const refused = !request.created && wasRefused(cause);
      if (refused) attempt.current = null;
      setFailure(refused ? 'refused' : 'unsure');
      setSending(false);
    }
  };

  return (
    <Stack
      component="form"
      spacing={2.5}
      onSubmit={(event: React.FormEvent) => {
        event.preventDefault();
        if (ready && !sending) void give();
      }}
    >
      <Field autoFocus required label={t('agentPage.goal.what')} placeholder={t('agentPage.goal.example')} multiline {...text('title')} />
      <Field label={t('agentPage.goal.context')} placeholder={t('personas.goal.field.contextPlaceholder')} multiline minRows={3} {...text('context')} />
      <SettingRow label={t('agentPage.goal.keepGoing')} description={t('agentPage.goal.keepGoingHelp')}>
        {({ id, descriptionId }) => (
          <Switch
            checked={form.ongoing}
            disabled={sending || failure === 'unsure'}
            onChange={(_event, ongoing) => set({ ongoing })}
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
      {form.ongoing ? (
        <Field label={t('agentPage.goal.reachedWhen')} help={t('agentPage.goal.reachedWhenHelp')} multiline minRows={2} {...text('criteria')} />
      ) : null}
      <Fold title={t('ui.moreOptions')}>
        <Stack spacing={2.5}>
          <Field
            select
            label={t('agentPage.priority')}
            value={form.priority}
            disabled={sending || failure === 'unsure'}
            onChange={({ target }) => set({ priority: target.value as PersonaPriority })}
          >
            {PERSONA_PRIORITIES.map((value) => <MenuItem key={value} value={value}>{t(`personas.priority.${value}`)}</MenuItem>)}
          </Field>
          {form.ongoing ? (
            <>
              <Field label={t('agentPage.goal.pause')} type="number" error={problems.pause} {...text('pause')} />
              <Field label={t('agentPage.goal.perDay')} help={t('agentPage.goal.perDayHelp')} type="number" error={problems.perDay} {...text('perDay')} />
              <Field label={t('agentPage.goal.atMost')} help={t('agentPage.goal.atMostHelp')} type="number" error={problems.atMost} {...text('atMost')} />
            </>
          ) : null}
        </Stack>
      </Fold>
      {failure ? (
        <Typography role="alert" color="error">{t(failure === 'refused' ? 'agentPage.failed' : 'agentPage.goal.unsure')}</Typography>
      ) : null}
      <MainButton type="submit" loading={sending} disabled={!ready} sx={{ alignSelf: 'flex-start' }}>
        {t(failure ? 'ui.tryAgain' : 'agentPage.goal.start')}
      </MainButton>
    </Stack>
  );
}

export default function GoalSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={t('agentPage.goal.give')} onClose={onClose}>
      <GoalForm onDone={onClose} />
    </Sheet>
  );
}
