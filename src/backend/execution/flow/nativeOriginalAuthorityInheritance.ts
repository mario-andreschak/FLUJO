import type { FlowExecutionAuthority } from './types';

const registryNow = () => (globalThis as typeof globalThis & {
  __flujoNativeOriginalAuthorities?: WeakMap<object, unknown>;
}).__flujoNativeOriginalAuthorities;

/** Whether the AI's own program begins only once the saved chat says what the live one says (nativeOriginLineage.ts). */
export const beginsFromSavedChat = (authority: FlowExecutionAuthority | undefined): boolean =>
  Boolean(authority && registryNow()?.has(authority));

/** Causal wrappers inherit only an already-minted opaque binding. This module
 * has no host/provider dependencies and exposes no mint or registry setter. */
export function inheritNativeOriginalAuthority(parent: FlowExecutionAuthority, child: FlowExecutionAuthority): void {
  const registry = registryNow();
  const binding = registry?.get(parent);
  if (binding) registry!.set(child, binding);
}
