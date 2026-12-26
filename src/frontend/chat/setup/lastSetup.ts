import { useMemo } from 'react';
import omit from 'lodash/omit';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { readWorkspaceUiPreference, writeWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { triedAgent } from '@/frontend/utils/insideOtherPage';
import type { ChatSetup } from '@/shared/types/chatPage';

/** What a new chat begins with: the choices of the last one. */
type LastSetup = Partial<Pick<ChatSetup, 'answerer' | 'folder' | 'level' | 'meeting'>>;

/** When it asks until somebody chose something else. */
export const USUAL_LEVEL: ChatSetup['level'] = 'matters';

const PLACE = 'flujo-new-chat-setup';

export const readLastSetup = () => readWorkspaceUiPreference<LastSetup>(PLACE, {});

export function useLastSetup(): LastSetup {
  const kept = useBrowserValue(() => JSON.stringify(readLastSetup()), '{}');
  return useMemo(() => JSON.parse(kept) as LastSetup, [kept]);
}

/**
 * The next new chat starts with this: with the newest version of an agent, and on the branch its folder is on then. A
 * chat that only tries an agent changes nothing for it.
 */
export function rememberSetup(news: LastSetup): void {
  if (triedAgent() !== undefined) return;
  const { answerer, folder, level, meeting } = { ...readLastSetup(), ...news };
  writeWorkspaceUiPreference<LastSetup>(PLACE, {
    answerer: answerer && omit(answerer, 'version'),
    folder: folder && omit(folder, 'branch'),
    level,
    meeting: meeting && omit(meeting, 'parentMeetingId'),
  });
}

/** New chats begin with the AI for new chats again, not with who answered the last one. */
export const forgetLastAnswerer = () => rememberSetup({ answerer: undefined });
