import { NextResponse } from 'next/server';
import { refusal } from '@/shared/refusal';
import { assertLocalRequest, mayBeAtUnknownComputer } from '@/utils/http/localRequest';

/** A stranger is not told that a chat is there. In Docker it may be the owner whom FLUJO cannot see, so it says that. */
export function hiddenChatResponse(request: Request): NextResponse {
  return (mayBeAtUnknownComputer(request) && assertLocalRequest(request, { strictLoopback: true }))
    || NextResponse.json(refusal('chat-gone', 'There is no such chat.'), { status: 404 });
}
