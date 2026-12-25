'use client';

import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { chatAddress, placeOfMeetingLink } from '@/frontend/utils/chatAddresses';
import type { MeetingRecord } from '@/shared/types/meeting';

/** What other AIs said about a chat stands in that chat. */
async function chatOfOpinion(id: string): Promise<string | undefined> {
  const response = await fetch(withWorkspaceUrl(`/v1/meetings/${encodeURIComponent(id)}?events=none`));
  const { meeting } = await response.json() as { meeting?: MeetingRecord };
  return meeting?.mode === 'consult' ? meeting.origin?.conversationId : undefined;
}

/** Meetings are chats. Whoever has an address of a meeting from before gets to it. */
export default function MeetingsPage() {
  const router = useRouter();
  const params = useSearchParams();
  useEffect(() => {
    let isHere = true;
    const id = params.get('meeting');
    void (id ? chatOfOpinion(id).catch(() => undefined) : Promise.resolve(undefined)).then(chat => {
      if (isHere) router.replace(chat ? chatAddress(chat) : placeOfMeetingLink(params));
    });
    return () => { isHere = false; };
  }, [router, params]);
  return null;
}
