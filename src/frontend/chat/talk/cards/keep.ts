import { useCallback, useState } from 'react';
import { useChatActions, useChatStore } from '../../store/react';

/**
 * What the person typed or chose in a part of a chat. Like the words in the message box it is still there after a
 * look into another chat, a reload, or a no of the server.
 */
export function useKept<Value>(
  box: string, first: () => Value,
): [value: Value, keep: (next: Value) => void, forget: () => void] {
  const { changeDraft } = useChatActions();
  const [begin] = useState(first);
  const kept = useChatStore(state => state.drafts.get(box)?.typed) as Value | undefined;
  const keep = useCallback((typed: Value) => changeDraft(box, { typed }), [changeDraft, box]);
  const forget = useCallback(() => changeDraft(box, { typed: undefined }), [changeDraft, box]);
  return [kept ?? begin, keep, forget];
}
