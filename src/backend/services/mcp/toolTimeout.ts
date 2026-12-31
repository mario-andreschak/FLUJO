/** Node's longest timer, about 24 days. The MCP SDK and Node take no longer one, and progress starts it again. */
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * What a model reads when a tool call ran out of time (#1701). FLUJO asked the server
 * to stop, but the tool may already have done its work, so neither outcome is known:
 * a model that assumes "nothing happened" may run a payment or a send twice.
 */
export function toolTimeoutMessage(seconds: number): string {
  return `Tool execution timed out after ${seconds} seconds. FLUJO asked the server to stop, but the tool may `
    + 'already have done its work, so the outcome is unknown. Check the result before calling it again.';
}

/** What a model reads when the server of a running tool call is gone or stayed silent for very long. */
export function serverGoneMessage(serverName: string): string {
  return `"${serverName}" no longer answers, so FLUJO stopped waiting for this tool call. The tool may `
    + 'already have done its work, so the outcome is unknown. Check the result before calling it again.';
}

/** What a model reads when the line to the server broke while the tool worked: the server is on another computer, or it ended. */
export function lineBrokeMessage(serverName: string): string {
  return `The connection to "${serverName}" broke while this tool call ran. The tool may `
    + 'already have done its work, so the outcome is unknown. Check the result before calling it again.';
}

export function endedDuringCallMessage(serverName: string): string {
  return `"${serverName}" was stopped or restarted while this tool call ran. The tool may already have done `
    + 'some of its work, so check the result before calling it again.';
}

export function endedBeforeCallMessage(serverName: string): string {
  return `"${serverName}" was stopped or restarted before this tool call began. You can call it again.`;
}
