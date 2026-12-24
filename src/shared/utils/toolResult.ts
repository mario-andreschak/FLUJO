import type { FlujoChatMessage } from '@/shared/types/chat';

const MAY_SAY_ERROR = /^\s*\{[^]*"(?:isError|error)"\s*:/;

type ToolResult = Pick<FlujoChatMessage, 'content' | 'ui' | 'toolFailed'>;

function saysError({ content, ui, toolFailed }: ToolResult): boolean {
  if (toolFailed || ui?.isError) return true;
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
 * Whether a saved tool result says that the tool did not work. FLUJO saves the tool's own error flag as `toolFailed`;
 * results of older versions only have their words: `isError`, an `error`, or a reason behind "Error: ". A result can
 * be long and is asked for again and again, so it is read once.
 */
export function isFailedToolResult(result: ToolResult): boolean {
  const failed = known.get(result) ?? saysError(result);
  known.set(result, failed);
  return failed;
}
