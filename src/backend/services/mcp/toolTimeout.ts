/**
 * What a model reads when a tool call ran out of time (#1701). FLUJO asked the server
 * to stop, but the tool may already have done its work, so neither outcome is known:
 * a model that assumes "nothing happened" may run a payment or a send twice.
 */
export function toolTimeoutMessage(seconds: number): string {
  return `Tool execution timed out after ${seconds} seconds. FLUJO asked the server to stop, but the tool may `
    + 'already have done its work, so the outcome is unknown. Check the result before calling it again.';
}
