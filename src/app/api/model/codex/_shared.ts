import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { programAccess } from '@/backend/services/model/programAccess';
import { HOSTED_CUSTOMER_REFUSED, hostedCustomerModelRefusal } from '@/backend/services/security/hostedCustomer';

/** What these routes answer is for this person only and never stored on the way. */
export const signInAnswer = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** Signing in is the person's own action, on a computer whose AI programs and sign-in they may use. */
export async function whyNoSignIn(): Promise<Response | undefined> {
  const hosted = hostedCustomerModelRefusal({ provider: 'codex', adapter: 'codex-cli' });
  if (hosted) return signInAnswer({ error: hosted, code: HOSTED_CUSTOMER_REFUSED }, 403);
  if (hasExecutionExtensionContext() || !(await programAccess()).signIn) {
    return signInAnswer({ error: 'You may not sign in with ChatGPT on this computer. Use a key of your own, or ask an admin.' }, 403);
  }
  return undefined;
}
