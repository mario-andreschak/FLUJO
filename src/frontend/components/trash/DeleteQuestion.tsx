import { Question } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** More things than this are asked about before they are deleted. Fewer go at once, with Undo. */
const WITHOUT_QUESTION = 10;

export const needsQuestion = (count: number) => count > WITHOUT_QUESTION;

/** Asked before many things of one kind are deleted at once. */
export function DeleteQuestion({ things, description, isReading, onDelete, onKeep }: {
  /** How many of what, like "12 agents". */
  things: string;
  /** What becomes of them, when it is more than waiting in "Recently deleted". */
  description?: string;
  /** What the question is about is still looked up. */
  isReading?: boolean;
  onDelete: () => void;
  onKeep: () => void;
}) {
  const { t } = useI18n();
  return (
    <Question
      open
      title={t('trash.deleteMany', { things })}
      description={description ?? t('trash.deleteManyBody')}
      actionLabel={t('trash.deleteThese', { things })}
      safeLabel={t('trash.keepThem')}
      isUnderWay={isReading}
      onAction={onDelete}
      onClose={onKeep}
    />
  );
}
