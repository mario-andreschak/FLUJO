import type { Model } from './model';

/** The AI subscriptions FLUJO uses through a program on the computer running it (#1740). */
export const SUBSCRIPTION_PROVIDERS = ['codex', 'claude-subscription', 'antigravity-cli'] as const;
export type SubscriptionProvider = typeof SUBSCRIPTION_PROVIDERS[number];

export function isSubscriptionProvider(value: unknown): value is SubscriptionProvider {
  return SUBSCRIPTION_PROVIDERS.some(provider => provider === value);
}

/**
 * What is still missing before a found subscription works in FLUJO:
 * - `sign-in`: sign in once, in the wizard step of this subscription.
 * - `paste-token`: Claude Code here is not signed in to a Claude subscription FLUJO may use, so a token from `claude setup-token` is needed.
 * - `check-sign-in`: Antigravity's Google sign-in is only known by listing agy's models, which starts agy.
 * - `repair`: the program or its login cannot be used as it is.
 * - `not-allowed`: this person may not use the computer's own sign-in or start programs on it.
 */
export type SubscriptionNextStep = 'sign-in' | 'paste-token' | 'check-sign-in' | 'repair' | 'not-allowed';

export interface DetectedSubscription {
  provider: SubscriptionProvider;
  /** The person uses this subscription's program on the computer running FLUJO. */
  found: boolean;
  /** FLUJO can add a model that works now, without any more setup. */
  ready: boolean;
  next?: SubscriptionNextStep;
}

/** GET /api/model/subscriptions */
export interface SubscriptionDetectionResponse {
  subscriptions: DetectedSubscription[];
  /** Ids of the models this request added because FLUJO had none. */
  added: string[];
}

/** POST /api/model/subscriptions: the model FLUJO suggests for a ready subscription, not saved yet. */
export interface SubscriptionModelSuggestion {
  model: Model;
}
