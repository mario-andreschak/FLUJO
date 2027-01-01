/**
 * The parts of the browser checks in e2e/features. The full check runs each on a machine of its own, and each takes about
 * as long as the others. What no other part names belongs to "pages", so a new file cannot be forgotten.
 */
export const BROWSER_PARTS = Object.freeze({ texts: '**/every-text-fits.spec.ts', controls: '**/every-control.spec.ts', pages: undefined });

/** What Playwright runs of them: one part, or everything without a name. */
export function filesOfPart(part) {
  if (!part) return {};
  if (!Object.hasOwn(BROWSER_PARTS, part)) throw new Error(`The browser checks have no part "${part}", only ${Object.keys(BROWSER_PARTS).join(', ')}.`);
  const named = BROWSER_PARTS[part];
  return named ? { testMatch: named } : { testIgnore: Object.values(BROWSER_PARTS).filter(Boolean) };
}
