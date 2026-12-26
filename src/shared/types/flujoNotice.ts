/**
 * Every way FLUJO itself steers a model mid-run (#1701). Most are a short
 * message FLUJO adds to the conversation; the retries and the temperature raise
 * change the next request instead. Statistics count each one per step and
 * model, so changes to this guidance can be measured on real runs.
 */
export const FLUJO_NOTICE_KINDS = [
  'repeat_hint',
  'repeat_temperature',
  'unattended_nudge',
  'turn_limit',
  'run_limit',
  'finish_answer',
  'empty_reply_retry',
  'empty_reply_nudge',
  'restarted',
  'brought_back',
  'late_result',
  'broken_off',
  'missing_app',
] as const;

export type FlujoNoticeKind = typeof FLUJO_NOTICE_KINDS[number];

const KINDS = new Set<string>(FLUJO_NOTICE_KINDS);

export function isFlujoNoticeKind(value: unknown): value is FlujoNoticeKind {
  return typeof value === 'string' && KINDS.has(value);
}
