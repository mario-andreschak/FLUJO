import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatListQuery } from '@/shared/types/chatPage';
import type { ListGroup } from '@/shared/chat/chatSections';
import { sourceNames } from './rowFacts';

/** Months of another year say their year. */
export function groupNameOf(
  group: ListGroup,
  startOfToday: number,
  { t, formatDate }: Pick<ReturnType<typeof useI18n>, 't' | 'formatDate'>,
): string {
  switch (group.kind) {
    case 'opened': return t('chat.list.group.opened');
    case 'needs-you': return t('chat.list.group.needsYou');
    case 'working': return t('chat.list.group.working');
    case 'paused': return t('chat.list.state.paused');
    case 'working-and-paused': return t('chat.list.group.workingAndPaused');
    case 'pinned': return t('chat.list.group.pinned');
    case 'automations': return t('chat.list.source.schedule');
    case 'said': return t('chat.list.group.said');
    case 'today': return t('chat.talk.today');
    case 'yesterday': return t('chat.talk.yesterday');
    case 'week': return t('chat.list.group.week');
    case 'month': {
      const isThisYear = new Date(group.month!).getFullYear() === new Date(startOfToday).getFullYear();
      return formatDate(group.month!, { month: 'long', ...(isThisYear ? {} : { year: 'numeric' }) });
    }
    case 'folder': return group.name ?? t('chat.list.group.noFolder');
    case 'agent': return group.name ?? t('chat.list.group.noAgent');
    case 'automation': return group.name ?? t('chat.list.group.noAutomation');
    case 'others': return '';
    case 'source': return t(sourceNames()[group.name as NonNullable<ChatListQuery['source']>]!);
  }
}
