'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TodoEventItem } from '@/shared/types/execution/events';
import { useChatStore } from '../../store/react';
import { Mark, Section, type MarkState } from '../pieces';
import styles from './Progress.module.css';

const stateOf: Record<TodoEventItem['status'], MarkState> = {
  pending: 'open', in_progress: 'working', done: 'done', cancelled: 'stopped',
};

export function Todos({ chatId }: { chatId: string }) {
  const { t, formatNumber } = useI18n();
  const todos = useChatStore(state => state.chats.get(chatId)?.todos);
  const isWorking = useChatStore(state => state.chats.get(chatId)?.run !== undefined);
  if (!todos?.length) return null;
  const counted = {
    done: formatNumber(todos.filter(todo => todo.status === 'done').length),
    total: formatNumber(todos.length),
  };
  return (
    <Section title={t('chat.details.todo', counted)} section="todos">
      <ul className={styles.todos}>
        {todos.map(({ id, content, status, delegated }) => (
          <li key={id} className={status === 'done' || status === 'cancelled' ? styles.over : undefined}>
            <Mark state={status === 'in_progress' && !isWorking ? 'open' : stateOf[status]} />
            <span>
              {content}
              {delegated && (
                <span className={styles.delegated}>
                  {t('chat.details.todoOf', {
                    done: formatNumber(delegated.done),
                    total: formatNumber(delegated.total),
                    name: delegated.name ?? t('chat.details.helper'),
                  })}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}
