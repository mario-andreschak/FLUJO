"use client";

import { useCallback, useRef, useState } from 'react';
import { chatService } from '@/frontend/services/chat';
import { useLatest } from '@/frontend/hooks/useLatest';
import type { ConversationModelOverrides } from '@/shared/types/model/overrides';

/** The AI a Quick Chat runs on and the settings this chat changed. */
export interface QuickChatConfig {
  quickChatModelId?: string;
  modelOverrides?: ConversationModelOverrides;
}

interface QuickChatConfigOptions {
  conversationId: string | null;
  saved: QuickChatConfig;
  /** A split chat the server does not know yet: its settings travel with its first message. */
  isUnsaved: (conversationId: string) => boolean;
  onSaved: (conversationId: string, config: QuickChatConfig) => void;
  onFailed: (conversationId: string, error: unknown) => void;
}

/**
 * Changes a Quick Chat's AI and settings. A change shows at once; the saves of one chat run one
 * after another. When the last one has settled the chat shows what the server holds, so a failed
 * save takes back only its own change. Chats never wait for each other.
 */
export function useQuickChatConfig(options: QuickChatConfigOptions) {
  const { conversationId, saved } = options;
  const latest = useLatest(options);
  const [pending, setPending] = useState<Record<string, QuickChatConfig>>({});
  const saves = useRef(new Map<string, Promise<void>>());

  const change = useCallback((update: QuickChatConfig) => {
    const { conversationId: id, saved: before, isUnsaved, onSaved } = latest.current;
    if (!id) return;
    if (isUnsaved(id)) {
      onSaved(id, { ...before, ...update });
      return;
    }
    setPending((all) => ({ ...all, [id]: { ...(all[id] ?? before), ...update } }));
    const request = {
      ...('quickChatModelId' in update ? { quickChatModelId: update.quickChatModelId } : {}),
      ...('modelOverrides' in update ? { modelOverrides: update.modelOverrides ?? null } : {}),
    };
    const save: Promise<void> = (saves.current.get(id) ?? Promise.resolve())
      .then(() => chatService.updateConversationQuickChatConfig(id, request))
      .then(
        ({ quickChatModelId, modelOverrides }) => latest.current.onSaved(id, { quickChatModelId, modelOverrides }),
        (error: unknown) => latest.current.onFailed(id, error),
      )
      .then(() => {
        if (saves.current.get(id) !== save) return;
        saves.current.delete(id);
        setPending(({ [id]: _settled, ...others }) => others);
      });
    saves.current.set(id, save);
  }, [latest]);

  /** Resolves once the chat's settings are saved, so its next message uses them. */
  const settled = useCallback((id: string) => saves.current.get(id) ?? Promise.resolve(), []);

  return { config: (conversationId ? pending[conversationId] : undefined) ?? saved, change, settled };
}
