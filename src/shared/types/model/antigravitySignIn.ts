import type { Model } from './model';
import { resolveModelAdapter } from './provider';
import { propertyOf } from '@/shared/utils/records';

/**
 * An Antigravity model without an API key runs on the Google sign-in of the
 * Antigravity CLI on the computer running FLUJO. Google's terms
 * (https://antigravity.google/terms/) allow that sign-in only for its owner's
 * own use through Antigravity's supported ways, such as FLUJO calling the
 * unchanged CLI as an agent in a flow. It may not serve other apps as a model,
 * or several people. A model with a Gemini API key has none of these limits.
 *
 * FLUJO picks the sign-in only when the saved key is empty. A saved key that
 * resolves to nothing (an empty variable) fails as a broken key and never
 * falls back to the sign-in, so the saved text decides.
 */
export function usesAntigravitySignIn(model: Pick<Model, 'provider' | 'adapter' | 'ApiKey' | 'fallbackPolicy'>): boolean {
  return !model.fallbackPolicy && resolveModelAdapter(model.provider, model.adapter) === 'antigravity-cli'
    && !model.ApiKey?.trim();
}

/**
 * The `model:status` kind of a run that waits for a free Antigravity run on
 * its Google sign-in: state `waiting` while it waits, `started` once it runs.
 */
export const ANTIGRAVITY_RUN_WAIT_STATUS = 'antigravity_run_wait';

/**
 * FLUJO's reason for not using the computer's Antigravity sign-in, from a
 * failed request whose answer carries an `antigravity_sign_in_` code, or
 * `undefined` for any other failure.
 */
export function antigravitySignInRefusal(error: unknown): string | undefined {
  const code = propertyOf(propertyOf(error, 'data'), 'code') ?? propertyOf(error, 'code');
  return typeof code === 'string' && code.startsWith('antigravity_sign_in_') && error instanceof Error && error.message
    ? error.message : undefined;
}
