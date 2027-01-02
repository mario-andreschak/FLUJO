'use client';

import { DecisionCard } from '@/frontend/chat/talk/cards/DecisionCard';
import { MatterCard } from '@/frontend/chat/talk/cards/MatterCard';
import { matterOfRow } from '@/frontend/chat/talk/cards/matterOfRow';
import { putAway } from '@/frontend/chat/store';
import { useChatActions, useChatStore } from '@/frontend/chat/store/react';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { asksNow, chatNameOf, chatOfEnd, type Matter } from '@/shared/types/chatPage';

/** The open matters with these ids, as far as they are still open: what was answered a moment ago is gone at once. */
export function useMatters(ids: readonly string[]): readonly Matter[] {
  const { t } = useI18n();
  const matters = useChatStore((state) => state.matters);
  const rows = useChatStore((state) => state.rows);
  return ids.flatMap((id) => {
    const ended = chatOfEnd(id);
    const row = ended === undefined ? undefined : rows.get(ended);
    const matter = matters.get(id) ?? (row && matterOfRow(row, t));
    return matter && asksNow(matter, rows.get(matter.chat)) ? matter : [];
  });
}

/** What a chat of the agent asks, to be answered right here, below the name of that chat. */
export default function AgentMatter({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const store = useChatActions();
  const row = useChatStore((state) => state.rows.get(matter.chat));
  const name = nameOfRow(row ?? { title: chatNameOf(matter) }, t);
  return (
    <div role="group" aria-label={name}>
      <QuietButton size="small" sx={{ ml: -1.25, minWidth: 0, color: 'text.primary', fontWeight: 400 }} href={magicLinkPath({ kind: 'conversation', id: matter.chat })}>{name}</QuietButton>
      {chatOfEnd(matter.id) === undefined
        ? <MatterCard matter={matter} />
        : <DecisionCard matter={matter} onPutAway={() => putAway(store, [matter.chat])} />}
    </div>
  );
}
