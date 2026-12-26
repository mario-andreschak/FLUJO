import { useEffect, useState } from 'react';
import { DeleteQuestion } from '@/frontend/components/trash/DeleteQuestion';
import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatsOfOthers } from '@/shared/types/chatPage';
import { useChatActions } from '../store/react';
import type { ListActions, ListQuestion } from './useListActions';

const isRead = (question: ListQuestion) => question.about !== 'delete' || question.count === undefined;

/** Whose chats are among them. Missing until it is known, a moment after the question. */
function useSaidOfOthers(question: ListQuestion | undefined): string | undefined {
  const { t, tp, formatList } = useI18n();
  const { chatsOfOthers } = useChatActions();
  const [known, setKnown] = useState<{ question: ListQuestion; others?: ChatsOfOthers }>();
  useEffect(() => {
    if (!question || !isRead(question)) return;
    void chatsOfOthers(question.about === 'empty-trash' ? { filter: { ...question.query, view: 'deleted' } } : { ids: question.ids })
      .then(others => setKnown({ question, others }));
  }, [question, chatsOfOthers]);
  if (!question || known?.question !== question) return undefined;
  const { others } = known;
  if (!others) return '';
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
  const isReading = ofOthers === undefined;
  if (question.about === 'delete') {
    return (
      <DeleteQuestion
        things={tp('chat.list.thisMany', question.count ?? question.ids.length)}
        description={`${ofOthers ?? ''} ${t('chat.list.deleteManyBody')}`.trim()}
        isReading={isReading}
        onDelete={() => actions.agree(question)}
        onKeep={actions.doNothing}
      />
    );
  }
  return (
    <Question
      open
      title={tp('chat.list.emptyTrashTitle', question.about === 'empty-trash' ? question.count : question.ids.length)}
      description={`${ofOthers ?? ''} ${t('chat.list.emptyTrashBody')}`.trim()}
      isUnderWay={isReading}
      actionLabel={t('trash.deleteForGood')}
      safeLabel={t('trash.keepThem')}
      onAction={() => actions.agree(question)}
      onClose={actions.doNothing}
    />
  );
}
