import { useMemo } from 'react';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { workspaceLocalStorageKey } from '@/frontend/utils/workspaceSelection';
import type { ChatSetup } from '@/shared/types/chatPage';

const place = 'flujo-new-chat-setup';

function readPlace(): string {
  try {
    return window.localStorage.getItem(workspaceLocalStorageKey(place)) ?? '';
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
  writeWorkspaceUiPreference(place, { answerer, folder, level });
}

/** Everything a chat needs, once somebody is there who answers. */
export function completeSetup(chosen: Partial<ChatSetup>): ChatSetup | undefined {
  const { answerer } = chosen;
  return answerer && { apps: [], level: 'matters', ...chosen, answerer };
}
