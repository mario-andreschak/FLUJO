import { AsyncLocalStorage } from 'node:async_hooks';
import type { AccountPrincipal, BackgroundActor } from '@/shared/types/accounts';

/**
 * The signed-in person for the current request, kept next to the selected
 * workspace (#574). `withWorkspaceRoute` sets it once per request from the
 * session cookie or API token; it is never built from a query, header or body
 * claim. An automation runs with the person who set it up instead
 * ({@link runForAutomationStarter}). Work that knows no person (personas,
 * startup) runs without either and acts for the workspace owner.
 */

declare global {
  var __flujo_account_principal_als: AsyncLocalStorage<AccountPrincipal | BackgroundActor> | undefined;
}

function store(): AsyncLocalStorage<AccountPrincipal | BackgroundActor> {
  global.__flujo_account_principal_als ??= new AsyncLocalStorage<AccountPrincipal | BackgroundActor>();
  return global.__flujo_account_principal_als;
}

export function runWithAccountPrincipal<T>(principal: AccountPrincipal, task: () => T): T {
  return store().run(principal, task);
}

/** Whoever the current work acts for: a signed-in person, or an automation. */
export function currentActor(): AccountPrincipal | BackgroundActor | undefined {
  return store().getStore();
}

/** The signed-in person for this request, or `undefined` outside a signed-in request. */
export function currentAccountPrincipal(): AccountPrincipal | undefined {
  const actor = store().getStore();
  return actor?.kind === 'background' ? undefined : actor;
}

/**
 * Run a schedule or trigger for the person who set it up, whoever's request or
 * timer happens to start it. Without a recorded person it acts for the
 * workspace owner.
 */
export function runForAutomationStarter<T>(startedBy: string | undefined, task: () => T): T {
  return store().run({ kind: 'background', ...(startedBy ? { startedBy } : {}) }, task);
}

/** Runs one thing a person asked for that takes longer than their request, or goes on after a restart. */
export function runWhatWasAsked<T>({ startedBy, maySeeKeys }: Pick<BackgroundActor, 'startedBy' | 'maySeeKeys'>, task: () => T): T {
  return store().run({ kind: 'background', startedBy, maySeeKeys }, task);
}

/** The person who set up the automation that is running, or `undefined` outside one. */
export function currentAutomationStarter(): string | undefined {
  const actor = store().getStore();
  return actor?.kind === 'background' ? actor.startedBy : undefined;
}

/** Who the current work is done for: the person who asks, or the one who set it up. */
export function currentStarter(): string | undefined {
  return currentAccountPrincipal()?.userId ?? currentAutomationStarter();
}

/** Goes on with work that waited, for the one who set it going, whoever lets it go on. */
export function continueWorkOf<T>({ startedBy }: { startedBy?: string }, task: () => T): T {
  return !startedBy || startedBy === currentStarter() ? task() : runForAutomationStarter(startedBy, task);
}

/** Run work that must not act for the person who triggered it (it acts for the workspace owner instead). */
export function runWithoutAccountPrincipal<T>(task: () => T): T {
  return store().exit(task);
}
