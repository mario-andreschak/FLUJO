import type { ProblemCode } from '@/shared/problemCodes';

/** Where a shared value goes: to an app, to an AI, or to an agent of somebody else. */
export interface ValuePlace {
  kind: 'app' | 'ai' | 'agent';
  /** What a person calls it here. */
  name: string;
  /** The address, or for a program on this computer what FLUJO starts. */
  address: string;
}

/** A place a value may not go to yet, until somebody who may see stored keys says yes. */
export interface WaitingValue extends ValuePlace {
  value: string;
  askedBy?: string;
  /** The answer was no. */
  isRefused?: true;
}

export const samePlace = (one: ValuePlace, other: ValuePlace) => one.kind === other.kind && one.address === other.address;

export const SHARED_VALUE_WAITS = 'SHARED_VALUE_WAITS' satisfies ProblemCode;

/** What a failed call or a stopped agent says then. */
export const valueWaitsText = (value: string, { name, address }: ValuePlace) =>
  `The shared value "${value}" was not sent to "${name}" (${address}). It waits for a yes from somebody who may see keys.`;

const VALUE_WAITS = /The shared value "([^"]+)" was not sent to "([^"]*)" \(([\s\S]*?)\)\. It waits for a yes/;

/** What a failed answer waits for when a shared value may not go there yet. */
export function waitingValueIn(answer: string): { value: string; name: string; address: string } | undefined {
  const [, value, name, address] = VALUE_WAITS.exec(answer) ?? [];
  return value === undefined ? undefined : { value, name, address };
}
