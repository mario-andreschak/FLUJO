"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { workflowService } from '@/frontend/services/workflows';

/**
 * The chat page's view of Ultracode (#1706): whether `/ultracode on` holds for
 * the chat, the workflows saved as commands, and a version that changes when
 * a workflow of the chat changed (a live event, a command, a button).
 */
export function useChatWorkflows(conversationId: string | null) {
  const [ultracode, setUltracode] = useState<{ conversationId: string; mode: 'on' | 'off' } | null>(null);
  const [commands, setCommands] = useState<Array<{ name: string; description?: string }>>([]);
  const [version, setVersion] = useState(0);
  const request = useRef(0);

  const loadSetting = useCallback(() => {
    if (!conversationId) return Promise.resolve();
    const id = ++request.current;
    return workflowService.getChatUltracode(conversationId)
      .then((mode) => { if (id === request.current) setUltracode({ conversationId, mode }); }, () => undefined);
  }, [conversationId]);

  const loadCommands = useCallback(() => workflowService.listCommands().then(setCommands, () => undefined), []);

  useEffect(() => {
    void loadSetting();
  }, [loadSetting, version]);

  useEffect(() => {
    void loadCommands();
  }, [loadCommands, version]);

  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  return {
    ultracode: ultracode?.conversationId === conversationId ? ultracode.mode : 'off' as const,
    commands,
    version,
    refresh,
  };
}
