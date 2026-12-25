import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterAnswer } from '@/shared/types/chatPage';
import { boxOfMatter, problemId } from '../../store';
import { useChatActions, useChatStore } from '../../store/react';
import { sayMachine, useStartOfToday } from '../../store/timeWords';
import { useKept } from './keep';

/** What every card of an open matter needs: who asks, why the last answer was not taken, and how to answer. */
export function useMatter(matter: Matter) {
  const i18n = useI18n();
  const { t } = i18n;
  const today = useStartOfToday();
  const store = useChatActions();
  const problem = useChatStore(state => state.problems.get(problemId('matter', matter.id)));
  const helper = matter.helper && t('chat.card.helperAsks', {
    helper: (matter.kind !== 'task' && matter.title) || t('chat.card.aHelper'),
  });
  const machine = matter.machine && sayMachine(matter.machine, today, i18n);
  return {
    from: [helper, machine].filter(Boolean).join(' · ') || undefined,
    problem,
    answer: (given: MatterAnswer) => void store.answerMatter(matter.id, given),
    offers: (action: string) => matter.actions.includes(action),
  };
}

/** What the person typed or chose in this card. It goes with the matter. */
export function useTyped<Value>(matter: Matter, first: () => Value) {
  return useKept(boxOfMatter(matter), first);
}
