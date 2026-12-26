import { DeleteQuestion } from '@/frontend/components/trash/DeleteQuestion';
import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ListActions, ListQuestion } from './useListActions';

/** Asked before many chats are deleted at once, and before something is deleted for good. */
export function ListQuestions({ question, actions }: { question?: ListQuestion; actions: ListActions }) {
  const { t, tp } = useI18n();
  if (!question) return null;
  if (question.about === 'delete') {
    return (
      <DeleteQuestion
        things={tp('chat.list.thisMany', question.ids.length)}
        description={t('chat.list.deleteManyBody')}
        onDelete={() => actions.agree(question)}
        onKeep={actions.doNothing}
      />
    );
  }
  return (
    <Question
      open
      title={tp('chat.list.emptyTrashTitle', question.about === 'empty-trash' ? question.count : question.ids.length)}
      description={t('chat.list.emptyTrashBody')}
      actionLabel={t('trash.deleteForGood')}
      safeLabel={t('trash.keepThem')}
      onAction={() => actions.agree(question)}
      onClose={actions.doNothing}
    />
  );
}
