import { useEffect, useState } from 'react';
import { DeleteQuestion } from '@/frontend/components/trash/DeleteQuestion';
import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatsOfOthers } from '@/shared/types/chatPage';
import { useChatActions } from '../store/react';
import type { ListActions, ListQuestion } from './useListActions';

/** Whose chats are among them. It comes a moment after the question. */
function useSaidOfOthers(question: ListQuestion | undefined): string {
  const { t, tp, formatList } = useI18n();
  const { chatsOfOthers } = useChatActions();
  const [known, setKnown] = useState<{ question: ListQuestion; others?: ChatsOfOthers }>();
  useEffect(() => {
    if (!question) return;
    void chatsOfOthers(question.about === 'empty-trash' ? { filter: { ...question.query, view: 'deleted' } } : { ids: question.ids })
      .then(others => setKnown({ question, others }));
  }, [question, chatsOfOthers]);
  const others = known?.question === question ? known?.others : undefined;
  if (!question || !others) return '';
  return [
    others.count > 0 && tp('chat.list.ofOthers', others.count, { people: formatList(others.people.length ? others.people : [t('chat.list.otherPeople')]) }),
    question.about !== 'delete' && others.onlyForOwners > 0 && t('chat.list.onlyOwners'),
  ].filter(Boolean).join(' ');
}

/** Asked before many chats are deleted at once, and before something is deleted for good. */
export function ListQuestions({ question, actions }: { question?: ListQuestion; actions: ListActions }) {
  const { t, tp } = useI18n();
  const ofOthers = useSaidOfOthers(question);
  if (!question) return null;
  if (question.about === 'delete') {
    return (
      <DeleteQuestion
        things={tp('chat.list.thisMany', question.ids.length)}
        description={`${ofOthers} ${t('chat.list.deleteManyBody')}`.trim()}
        onDelete={() => actions.agree(question)}
        onKeep={actions.doNothing}
      />
    );
  }
  return (
    <Question
      open
      title={tp('chat.list.emptyTrashTitle', question.about === 'empty-trash' ? question.count : question.ids.length)}
      description={`${ofOthers} ${t('chat.list.emptyTrashBody')}`.trim()}
      actionLabel={t('trash.deleteForGood')}
      safeLabel={t('trash.keepThem')}
      onAction={() => actions.agree(question)}
      onClose={actions.doNothing}
    />
  );
}
