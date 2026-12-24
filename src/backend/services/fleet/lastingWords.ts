/** Differs on every answer of a machine or a provider, also when nothing changed there. */
const CHANGES_EVERY_TIME = new Set(['at', 'lastSeenAt', 'checkedAt', 'balanceReadAt', 'slowDescriptionAt', 'routes']);

/** What a machine or an account says about itself; the same words mean that nothing changed there. */
export function lastingWords(view: unknown): string {
  return JSON.stringify(view, (key, value) => (CHANGES_EVERY_TIME.has(key) ? undefined : value));
}
