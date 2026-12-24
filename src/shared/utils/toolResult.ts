import type { FlujoChatMessage } from '@/shared/types/chat';

const MAY_SAY_ERROR = /^\s*\{[^]*"(?:isError|error)"\s*:/;

type ToolResult = Pick<FlujoChatMessage, 'content' | 'ui'>;

function saysError({ content, ui }: ToolResult): boolean {
  if (ui?.isError) return true;
  if (typeof content !== 'string') return false;
  if (content.startsWith('Error: ')) return true;
  if (!MAY_SAY_ERROR.test(content)) return false;
  try {
    const { isError, error } = JSON.parse(content) as { isError?: unknown; error?: unknown };
    return isError === true || Boolean(error);
  } catch {
    return false;
  }
}

const known = new WeakMap<ToolResult, boolean>();

/**
 * Whether a saved tool result says that the tool did not work: an app says it with `isError` or an `error`, FLUJO
 * saves the reason behind "Error: ". A result can be long and is asked for again and again, so it is read once.
 */
export function isFailedToolResult(result: ToolResult): boolean {
  const failed = known.get(result) ?? saysError(result);
  known.set(result, failed);
  return failed;
}
