'use client';

import { UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useChatActions, useChatStore } from './store/react';

/** What the person can still undo, wherever in the chats they did it. */
export function Undos() {
  const words = useI18n();
  const { undo, letUndoGo } = useChatActions();
  const undos = useChatStore(state => state.undos);
  return (
    <UndoToast
      items={[...undos].map(([id, { name, says }]) => ({ id, name, message: says(words), onUndo: () => void undo(id) }))}
      onDismiss={letUndoGo}
    />
  );
}
