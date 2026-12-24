import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ListActions, ListQuestion } from './useListActions';

/** Asked before many chats are deleted at once, and before something is deleted for good. */
export function ListQuestions({ question, actions }: { question?: ListQuestion; actions: ListActions }) {
  const { t, tp } = useI18n();
  if (!question) return null;
  const many = question.about === 'delete' ? question.ids.length : undefined;
  return (
    <Question
      open
      title={many === undefined ? t('chat.list.emptyTrashTitle') : t('chat.list.deleteMany', { count: many })}
      description={t(many === undefined ? 'chat.list.emptyTrashBody' : 'chat.list.deleteManyBody')}
      actionLabel={many === undefined ? t('trash.deleteForGood') : tp('chat.list.deleteAction', many)}
      safeLabel={t('chat.list.keep')}
      onAction={() => actions.agree(question)}
      onClose={actions.doNothing}
    />
  );
}
