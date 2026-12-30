declare global {
  var __flujo_waiting_agents: Map<string, string[]> | undefined;
}

/** Whom each agent waits for right now. */
const waitsFor = global.__flujo_waiting_agents ??= new Map();

/** Whether the asked agent with memory could only answer after its callers: it does one thing at a time and waits for one of them. */
export function answersOnlyAfter(asked: string, callers: readonly string[]): boolean {
  const seen = new Set([asked]);
  for (const agent of seen) for (const next of waitsFor.get(agent) ?? []) seen.add(next);
  return callers.some(caller => seen.has(caller));
}

export const cannotAnswerNow = (name: string): string =>
  `"${name}" cannot answer now: it does one thing at a time, and that work is waiting for you. Go on without it.`;

export async function whileWaiting<T>(callers: readonly string[], asked: string, work: () => Promise<T>): Promise<T> {
  for (const caller of callers) waitsFor.set(caller, [...waitsFor.get(caller) ?? [], asked]);
  try {
    return await work();
  } finally {
    for (const caller of callers) {
      const left = [...waitsFor.get(caller) ?? []];
      left.splice(left.indexOf(asked), 1);
      if (left.length > 0) waitsFor.set(caller, left);
      else waitsFor.delete(caller);
    }
  }
}
