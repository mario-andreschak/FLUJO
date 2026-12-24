import assert from 'node:assert/strict';

export function parseProviderResponse(raw) {
  try { return JSON.parse(raw); } catch { /* Responses may arrive as SSE. */ }
  const events = raw.split(/\r?\n/).filter(line => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map(line => { try { return JSON.parse(line.slice(6)); } catch { return null; } }).filter(Boolean);
  const statuses = { 'response.completed': 'completed', 'response.failed': 'failed', 'response.incomplete': 'incomplete' };
  const terminal = events.findLast(event => statuses[event.type] && event.response);
  return { ...(terminal ? { ...terminal.response, status: terminal.response.status ?? statuses[terminal.type] } : {
    id: events.find(event => event.response?.id)?.response?.id,
    model: events.find(event => event.response?.model)?.response?.model,
    status: 'unresolved', usage: events.findLast(event => event.response?.usage)?.response?.usage,
    content: events.filter(event => event.type === 'response.output_text.delta').map(event => event.delta ?? '').join(''),
  }), sseEvents: events.length, eventTypes: [...new Set(events.map(event => event.type))] };
}

/** An Anthropic reply, whole or streamed, with the status and token counts the checks read. */
/**
 * A user message's own text without the lines FLUJO adds after it on the wire (#1701 plan PR 6): the
 * time it was sent, after a note that the previous reply was cut off, and the folder the chat works in. `withFlujoLines` in
 * src/backend/execution/flow/messageClock.ts writes them; its test checks the two stay in step.
 */
export function withoutSentLine(text) {
  return text.replace(/(?:\n\n)?(?:\[FLUJO\] Your previous reply reached its output limit[^\n]*\n)?\[FLUJO\] Sent (?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(UTC[+-]\d{2}:\d{2}\)(?:\n\[FLUJO\] Working folder: [^\n]*)?$/, '');
}

export function parseAnthropicReply(raw) {
  let message;
  try { message = JSON.parse(raw); } catch { /* streamed */ }
  if (!message) {
    const events = raw.split(/\r?\n/).filter(line => line.startsWith('data: '))
      .map(line => { try { return JSON.parse(line.slice(6)); } catch { return null; } }).filter(Boolean);
    const failure = events.find(event => event.type === 'error');
    const deltas = events.filter(event => event.type === 'message_delta');
    const start = events.find(event => event.type === 'message_start')?.message ?? {};
    message = { ...start, type: failure ? 'error' : 'message', ...(failure ? { error: failure.error } : {}),
      stop_reason: deltas.at(-1)?.delta?.stop_reason ?? start.stop_reason,
      usage: Object.assign({ ...start.usage }, ...deltas.map(event => event.usage ?? {})),
      content: events.filter(event => event.delta?.type === 'text_delta').map(event => event.delta.text).join(''),
      sseEvents: events.length };
  }
  // A native summary reports its tokens per iteration; the top-level counts are zero there.
  const iterations = message.usage?.iterations ?? [];
  const add = field => (message.usage?.[field] ?? 0) + iterations.reduce((sum, item) => sum + (item[field] ?? 0), 0);
  return { ...message, status: message.type === 'message' && message.stop_reason && !message.error ? 'completed'
    : message.type === 'error' ? 'failed' : 'unresolved',
    ...(message.usage ? { usage: { ...message.usage, input_tokens: add('input_tokens'), output_tokens: add('output_tokens') } } : {}) };
}
/** A provider can return HTTP 200 with a failed Responses envelope, then the
 * actual adapter retries. Require one completed result, without mistaking that
 * recovery for a second successful summary or hiding duplicate completions. */
export function assertSingleCompletedProviderCall(calls, kind) {
  const attempts = calls.filter(call => call.kind === kind);
  const completed = attempts.filter(call => call.status === 200
    && call.response?.status === 'completed' && !call.response.error);
  assert.equal(completed.length, 1, 'Expected exactly one completed ' + kind + ' response');
  assert.equal(attempts.at(-1), completed[0], 'The final attempt must be the completed response');
  for (const attempt of attempts) {
    if (attempt === completed[0]) continue;
    const response = attempt.response;
    const failedEnvelope = response?.status === 'failed'
      || (response?.error && !['completed', 'incomplete'].includes(response.status))
      // Older frozen traces recorded the failed event type but discarded its
      // terminal envelope. Keep that explicit failure evidence usable.
      || (response?.eventTypes?.includes('response.failed') && !response.eventTypes.includes('response.completed'));
    assert(attempt.status === undefined || attempt.status >= 500 || failedEnvelope,
      'Only failed transport/provider attempts may precede a completed response');
  }
  return completed[0];
}
