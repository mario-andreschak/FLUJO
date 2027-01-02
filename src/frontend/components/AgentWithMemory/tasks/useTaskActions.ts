"use client";

import { useMemo } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService, type PersonaWorkItemControlAction } from '@/frontend/services/personas';
import type { PersonaGoalState, PersonaTaskSummary, UpdatePersonaWorkItemInput } from '@/shared/types/enduringAgent';
import { useThisAgent } from '../AgentContext';

type Named = Pick<PersonaTaskSummary, 'id' | 'title'>;
/** A goal comes with how it stands. */
type Controlled = Named & { goal?: Pick<PersonaGoalState, 'state'> };

/** What a person does with a task or a goal. Everything happens at once; what ends something offers Undo. */
export function useTaskActions() {
  const { t } = useI18n();
  const { id: agentId, act, change, offerUndo, bringBack, hrefTo } = useThisAgent();
  return useMemo(() => {
    const control = (task: Controlled, action: PersonaWorkItemControlAction) => act(
      () => personasService.controlWorkItem(agentId, task.id, action),
      action === 'stop' ? {
        message: t('agentPage.task.stoppedNote', { title: task.title }),
        run: () => personasService.controlWorkItem(agentId, task.id, task.goal?.state === 'paused' ? 'pause' : 'retry'),
      } : undefined,
    );
    const save = (taskId: string, input: UpdatePersonaWorkItemInput) => (
      change(() => personasService.updateWorkItem(agentId, taskId, input))
    );
    return {
      control,
      save,
      openHref: (taskId: string) => hrefTo({ tab: 'tasks', section: taskId }),
      start: (task: Named) => act(() => personasService.assignWorkItem(agentId, task.id, { idempotencyKey: uuidv4() })),
      complete: (task: Named & Pick<PersonaTaskSummary, 'paused'>) => act(() => personasService.updateWorkItem(agentId, task.id, { status: 'completed' }), {
        message: t('agentPage.task.doneNote', { title: task.title }),
        run: () => personasService.updateWorkItem(agentId, task.id, { status: task.paused ? 'blocked' : 'open' }),
      }),
      remove: (task: Named) => act(async () => {
        const entry = await personasService.deleteWorkItem(agentId, task.id);
        offerUndo({ message: t('trash.deletedName', { name: task.title }), run: () => bringBack(entry) });
      }),
    };
  }, [act, agentId, bringBack, change, hrefTo, offerUndo, t]);
}
