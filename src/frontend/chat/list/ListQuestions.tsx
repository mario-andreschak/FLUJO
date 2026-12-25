import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ListActions, ListQuestion } from './useListActions';

/** Asked before many chats are deleted at once, and before something is deleted for good. */
export function ListQuestions({ question, actions }: { question?: ListQuestion; actions: ListActions }) {
  const { t, tp } = useI18n();
  if (!question) return null;
  const isForGood = question.about !== 'delete';
  const count = question.about === 'empty-trash' ? question.count : question.ids.length;
  return (
    <Question
      open
      title={isForGood ? tp('chat.list.emptyTrashTitle', count) : t('chat.list.deleteMany', { count })}
      description={t(isForGood ? 'chat.list.emptyTrashBody' : 'chat.list.deleteManyBody')}
      actionLabel={isForGood ? t('trash.deleteForGood') : tp('chat.list.deleteAction', count)}
      safeLabel={t('chat.list.keep')}
      onAction={() => actions.agree(question)}
      onClose={actions.doNothing}
    />
  );
}
