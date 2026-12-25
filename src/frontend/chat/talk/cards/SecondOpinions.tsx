'use client';

import ForumOutlined from '@mui/icons-material/ForumOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatStore, useChatWork } from '../../store/react';
import type { TalkTarget } from '../types';
import { LineCard, Mark, Working } from './Card';
import { WorkButtons, type WorkAction } from './WorkButtons';

const words = {
  asking: 'chat.card.askingOthers',
  resting: 'chat.card.othersWait',
  answered: 'chat.card.othersAnswered',
  failed: 'chat.card.othersFailed',
} as const;

const none = [] as const;

/** The other AIs that were asked, until the person writes on. What they say stands in the talk. */
export function useSecondOpinions(chatId: string) {
  const opinions = useChatWork(chatId, 'opinions') ?? none;
  const wroteAt = useChatStore(state => state.rows.get(chatId)?.lastUserMessageAt) ?? 0;
  return opinions.filter(({ state, at }) => state === 'asking' || state === 'resting' || at >= wroteAt);
}

export function SecondOpinions({ chatId, opinions, onShow }: {
  chatId: string;
  opinions: ReturnType<typeof useSecondOpinions>;
  onShow: (target: TalkTarget) => void;
}) {
  const { t, formatList } = useI18n();
  const { actOnSecondOpinion } = useChatActions();
  return opinions.map(({ id, participantNames, state }) => {
    const act = (action: Parameters<typeof actOnSecondOpinion>[2]) => () => actOnSecondOpinion(chatId, id, action);
    const actions: Record<typeof state, WorkAction[]> = {
      asking: [{ name: 'chat.card.stop', run: act('stop') }],
      resting: [{ name: 'chat.card.goOn', run: act('go-on') }, { name: 'chat.card.stop', run: act('stop') }],
      answered: [
        { name: 'chat.card.asMeeting', run: async () => { await act('make-meeting')(); onShow({ kind: 'meeting', id }); } },
        { name: 'chat.card.putAway', run: act('put-away') },
      ],
      failed: [{ name: 'chat.card.askAgain', run: act('go-on') }, { name: 'chat.card.putAway', run: act('put-away') }],
    };
    return (
      <LineCard
        key={id}
        id={`opinion:${id}`}
        mark={state === 'asking' ? <Working /> : <Mark icon={ForumOutlined} />}
        words={t(words[state], { names: formatList(participantNames) })}
      >
        <WorkButtons actions={actions[state]} />
      </LineCard>
    );
  });
}
