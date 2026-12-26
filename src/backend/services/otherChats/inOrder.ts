import type { TalkPart } from './types';

/** So many parts may come before the result of a step does. After that the step counts as ended without one. */
const PARTS_BEFORE_RESULT = 100;
export const ENDED_WITHOUT_RESULT = 'This step had no result when the chat was brought in.';

/**
 * An AI only goes on with a talk in which the results of a step come right after it. The other apps write down what
 * happens as it happens: words of the person can stand between a step and its result.
 */
export async function* inOrder(parts: AsyncIterable<TalkPart>): AsyncGenerator<TalkPart> {
  /** The steps without a result so far, and what the result will be called, whenever it comes. */
  const awaited = new Map<string, string>();
  let held: TalkPart[] = [];
  function* endOpenSteps(): Generator<TalkPart> {
    for (const [step, id] of awaited) yield { by: 'step', id, step, text: ENDED_WITHOUT_RESULT };
    awaited.clear();
  }
  const asResult = (part: TalkPart): TalkPart | undefined => {
    const id = part.by === 'step' ? awaited.get(part.step) : undefined;
    if (part.by !== 'step' || id === undefined) return undefined;
    awaited.delete(part.step);
    return { ...part, id };
  };

  function* next(isOver: boolean): Generator<TalkPart> {
    while (held.length > 0 && (awaited.size === 0 || isOver || held.length > PARTS_BEFORE_RESULT)) {
      yield* endOpenSteps();
      const part = held.shift()!;
      if (part.by === 'step') continue;
      yield part;
      if (part.by !== 'ai') continue;
      for (const step of part.steps) awaited.set(step.id, `${part.id}-${step.id}`);
      const others: TalkPart[] = [];
      for (const other of held) {
        const result = asResult(other);
        if (result) yield result;
        else others.push(other);
      }
      held = others;
    }
  }

  for await (const part of parts) {
    const result = asResult(part);
    if (result) yield result;
    else held.push(part);
    yield* next(false);
  }
  yield* next(true);
  yield* endOpenSteps();
}
