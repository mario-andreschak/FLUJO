import type { Model } from '@/shared/types/model';
import { resolveModelAdapter, type ModelAdapter, type ModelProvider } from '@/shared/types/model/provider';

/**
 * A host that runs FLUJO for its customers, one install per customer, sets
 * `FLUJO_HOSTED_CUSTOMER=1`. Such a FLUJO never runs a model through Claude
 * Code, Codex or Antigravity (programs made for one person's own sign-in) and
 * never gives a program the whole machine as an outside Ultrateam member.
 * See `docs/security/hosted-customer-policy.md`.
 *
 * A host that sets the variable at all means it: any value other than an
 * empty one or a plain "off" (`0`, `false`, `no`, `off`) turns it on, so a
 * typo such as `true` or `1 ` never leaves the guard quietly off.
 */
const OFF_VALUES: ReadonlySet<string> = new Set(['', '0', 'false', 'no', 'off']);

export function isHostedCustomer(): boolean {
  const value = process.env.FLUJO_HOSTED_CUSTOMER;
  return value !== undefined && !OFF_VALUES.has(value.trim().toLowerCase());
}

export const HOSTED_CUSTOMER_REFUSED = 'hosted_customer_refused';

const PROGRAM_ADAPTERS: ReadonlySet<ModelAdapter> = new Set(['claude-cli', 'codex-cli', 'antigravity-cli']);
const PROGRAM_PROVIDERS: ReadonlySet<ModelProvider> = new Set(['claude-subscription', 'codex', 'antigravity-cli']);
const PROGRAM_INSTALLS: ReadonlySet<string> = new Set(['claude', 'codex']);

/** True for a model that runs through Claude Code, Codex or Antigravity on this machine. */
export function runsThroughProgram(model: Pick<Model, 'provider' | 'adapter' | 'fallbackPolicy'>): boolean {
  if (model.fallbackPolicy) return false;
  return (model.provider !== undefined && PROGRAM_PROVIDERS.has(model.provider))
    || PROGRAM_ADAPTERS.has(resolveModelAdapter(model.provider, model.adapter));
}

/** Why this FLUJO may not save or run the model, or undefined when it may. */
export function hostedCustomerModelRefusal(model: Pick<Model, 'provider' | 'adapter' | 'fallbackPolicy'>): string | undefined {
  if (!isHostedCustomer() || !runsThroughProgram(model)) return undefined;
  return 'This hosted FLUJO does not run Claude Code, Codex or Antigravity models. Choose a model from an API provider instead, such as OpenRouter or Anthropic with an API key.';
}

/** Why outside Ultrateam members are refused, or undefined when the person may allow them. */
export function hostedCustomerOutsideWorkersRefusal(): string | undefined {
  if (!isHostedCustomer()) return undefined;
  return 'Outside workers (Claude Code or Codex with full access to this computer) are not available on this hosted FLUJO. Every team member is a FLUJO member here.';
}

/** Why the one-click installer may not install this AI program, or undefined when it may. */
export function hostedCustomerInstallRefusal(tool: string, label: string): string | undefined {
  if (!isHostedCustomer() || !PROGRAM_INSTALLS.has(tool)) return undefined;
  return `${label} cannot be installed on this hosted FLUJO, because it does not run Claude Code or Codex models. Choose a model from an API provider instead.`;
}

/** Thrown where a saved model would start running; reported to the person as a refusal, never retried. */
export class HostedCustomerRefusal extends Error {
  readonly code = HOSTED_CUSTOMER_REFUSED;
  readonly status = 403;
  constructor(message: string) {
    super(message);
    this.name = 'HostedCustomerRefusal';
  }
}

export function assertHostedCustomerMayRun(model: Pick<Model, 'provider' | 'adapter' | 'fallbackPolicy'>): void {
  const refusal = hostedCustomerModelRefusal(model);
  if (refusal) throw new HostedCustomerRefusal(refusal);
}
