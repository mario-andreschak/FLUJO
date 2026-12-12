/** Helpers (#1706: workflow helpers and Ultrateam members) run on a flow made for them, never saved. */
export function helperFlowId(childConversationId: string): string {
  return `helper-${childConversationId}`;
}

export function isHelperFlowId(flowId: string | null | undefined): boolean {
  return typeof flowId === 'string' && flowId.startsWith('helper-');
}
