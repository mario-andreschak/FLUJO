import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatStore, useStuckHelpers } from '../../store/react';
import type { TalkTarget } from '../types';
import { useDoing } from '../useDoing';
import { AskCard } from './Card';

/** Helpers that work on while the chat itself does nothing, or did not finish. */
export function useHelpersLine(chatId: string, onShow: (target: TalkTarget) => void) {
  const { t, tp, formatNumber } = useI18n();
  const { letHelpersGoOn } = useChatActions();
  const { isBusy, problem, run } = useDoing();
  const stuck = useStuckHelpers(chatId);
  const working = useChatStore(({ rows }) => {
    const row = rows.get(chatId);
    return row && !row.run ? row.helpers?.working ?? 0 : 0;
  });
  if (!working && !stuck && !problem) return undefined;
  return (
    <AskCard
      tone="quiet"
      title={working || !stuck ? tp('chat.talk.helpersWork', working) : t('chat.talk.helpersStuck', { count: formatNumber(stuck) })}
      problem={problem}
      buttons={(
        <>
          {stuck > 0 && (
            <QuietButton disabled={isBusy} onClick={() => void run(() => letHelpersGoOn(chatId, 'all'))}>
              {t('chat.talk.allGoOn', { count: formatNumber(stuck) })}
            </QuietButton>
          )}
          <QuietButton onClick={() => onShow({ kind: 'helpers' })}>{t('chat.card.showAll')}</QuietButton>
        </>
      )}
    />
  );
}
