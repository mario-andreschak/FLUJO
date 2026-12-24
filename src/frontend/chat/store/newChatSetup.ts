import { useMemo } from 'react';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';
import type { ChatSetup } from '@/shared/types/chatPage';

export const NEW_CHAT_SETUP = 'flujo-new-chat-setup';

function readPlace(): string {
  try {
    return window.localStorage.getItem(workspaceLocalStorageKey(NEW_CHAT_SETUP)) ?? '';
  } catch {
    return '';
  }
}

function parse(kept: string): Partial<ChatSetup> {
  try {
    return JSON.parse(kept) as Partial<ChatSetup>;
  } catch {
    return {};
  }
}

/** A new chat begins with what the last one was started with. */
export function useLastSetup(): Partial<ChatSetup> {
  const kept = useBrowserValue(readPlace, '');
  return useMemo(() => parse(kept), [kept]);
}

export function rememberSetup({ answerer, folder, level }: Partial<ChatSetup>) {
  writeWorkspaceUiPreference(NEW_CHAT_SETUP, { answerer, folder, level });
}

/** New chats begin with the AI for new chats again, not with who answered the last one. */
export const forgetLastAnswerer = () => rememberSetup({ ...parse(readPlace()), answerer: undefined });

/** Everything a chat needs, once somebody is there who answers. */
export function completeSetup(chosen: Partial<ChatSetup>): ChatSetup | undefined {
  const { answerer } = chosen;
  return answerer && { apps: [], level: 'matters', ...chosen, answerer };
}
