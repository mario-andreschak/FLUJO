"use client";

import React, { useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { MenuItem, Stack, Switch, Typography } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { Field, Fold, MainButton, SettingRow, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import {
  PERSONA_PRIORITIES,
  type CreatePersonaWorkItemInput,
  type PersonaPriority,
} from '@/shared/types/enduringAgent';
import { isTurnedOff } from '@/shared/utils/agentWork';
import { useThisAgent } from '../AgentContext';
import { dailyLimitProblem, pauseFromInput, pauseProblem, sessionLimitProblem } from './goalLimits';
import { useTaskActions } from './useTaskActions';
import { RequestError } from '@/frontend/utils/request';

const EMPTY = {
  title: '', context: '', priority: 'normal' as PersonaPriority, ongoing: true,
  criteria: '', pause: '15', perDay: '48', atMost: '',
};

type Request = Omit<CreatePersonaWorkItemInput, 'personaId'> & { id: string };

const answered = (cause: unknown, from: number, to: number) => (
  cause instanceof RequestError && cause.status >= from && cause.status <= to
);

function GoalForm({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const { id: agentId, persona, change } = useThisAgent();
  const { start } = useTaskActions();
  const off = isTurnedOff(persona);
  const [form, setForm] = useState(EMPTY);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<'failed' | 'unsure' | null>(null);
  /** What may have arrived already. It is sent again under the same id, so the goal is not given twice. */
  const unanswered = useRef<Request | null>(null);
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
    const request: Request = unanswered.current ?? {
      id: `work_${uuidv4().replaceAll('-', '')}`,
      title: form.title.trim(),
      ...(form.context.trim() ? { description: form.context.trim() } : {}),
      priority: form.priority,
      dependencyIds: [],
      ...(form.ongoing ? {
        goal: {
          successCriteria: criteria || t('personas.goal.ongoingCriteria'),
          completionPolicy: criteria ? 'success_criteria' as const : 'until_stopped' as const,
          continuationIntervalMs: pauseFromInput(form.pause),
          ...(form.atMost ? { maxRounds: Number(form.atMost) } : {}),
          ...(form.perDay ? { maxRoundsPerDay: Number(form.perDay) } : {}),
        },
      } : {}),
    };
    setSending(true);
    try {
      await change(async () => {
        if (off) await personasService.update(agentId, { lifecycleState: 'idle' });
        await personasService.createWorkItem(agentId, request).catch(async (cause) => {
          if (answered(cause, 400, 499) && !answered(cause, 409, 409)) {
            unanswered.current = null;
            throw cause;
          }
          unanswered.current = request;
          await personasService.getWorkItem(agentId, request.id).catch((lookup) => {
            if (answered(lookup, 404, 404)) unanswered.current = null;
            throw cause;
          });
        });
      });
    } catch {
      setFailure(unanswered.current ? 'unsure' : 'failed');
      setSending(false);
      return;
    }
    onDone();
    if (!request.goal) void start(request);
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
            disabled={isLookOnly || sending || failure === 'unsure'}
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
        <Typography role="alert" color="error">{t(failure === 'failed' ? 'agentPage.failedKept' : 'agentPage.goal.unsure')}</Typography>
      ) : null}
      {off ? <Typography color="textSecondary">{t('agentPage.isOff')}</Typography> : null}
      <MainButton type="submit" loading={sending} disabled={!ready} sx={{ alignSelf: 'flex-start' }}>
        {t(failure ? 'ui.tryAgain' : off ? 'agentPage.turnOnAndStart' : 'agentPage.goal.start')}
      </MainButton>
    </Stack>
  );
}

export default function GoalSheet({ open, title, onClose }: { open: boolean; title?: string; onClose: () => void }) {
  const { t } = useI18n();
  return (
    <Sheet open={open} title={title ?? t('agentPage.goal.give')} onClose={onClose}>
      <GoalForm onDone={onClose} />
    </Sheet>
  );
}
