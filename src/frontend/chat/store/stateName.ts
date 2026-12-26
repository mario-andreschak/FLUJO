import type { TranslationKey } from '@/frontend/i18n';
import type { ChatState } from '@/shared/types/chatPage';

export const stateName: Record<ChatState, TranslationKey> = {
  'needs-you': 'chat.list.state.needsYou',
  working: 'chat.list.state.working',
  paused: 'chat.list.state.paused',
  failed: 'chat.list.state.failed',
  done: 'chat.list.state.done',
};
