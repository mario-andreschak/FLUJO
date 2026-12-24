/**
 * A chat `role: "tool"` message holds text only. When an app's tool result
 * also holds pictures or files, the request translations (Messages and
 * Responses) carry them in a user message right after the results, each
 * call's group headed by one line that names the call.
 */

export function toolResultContentLabel(callId: string): string {
  return `Content returned by tool call ${callId}:`;
}

/** A chat `role: "tool"` message has no error flag, so the request translations put this before the result of a tool that failed. */
export const TOOL_ERROR_MARK = '[tool error] ';

/** Responses names its groups "Image returned by tool call <id>:" (src/shared/openaiResponses/requestToChat.ts). */
const LABEL = /^(?:Content|Image) returned by tool call (\S+):$/;

/** The call a heading line names, or undefined when the text is not one. */
export function callIdOfToolResultLabel(text: string): string | undefined {
  return LABEL.exec(text.trim())?.[1];
}
