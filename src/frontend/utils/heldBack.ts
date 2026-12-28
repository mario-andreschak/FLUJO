import { APP_NEEDS_RIGHT, appThatNeedsRight } from '@/shared/types/mcp/appUse';
import { SHARED_VALUE_WAITS, waitingValueIn } from '@/shared/types/valuePlaces';
import { toldReason } from './request';

/** The answer of a tool that says why FLUJO held something back, in the language of the page; nothing for any other answer. */
export function heldBackInWords(answer = ''): string | undefined {
  const waiting = waitingValueIn(answer);
  if (waiting) return toldReason({ code: SHARED_VALUE_WAITS, values: waiting });
  return appThatNeedsRight(answer) === undefined ? undefined : toldReason({ code: APP_NEEDS_RIGHT });
}
