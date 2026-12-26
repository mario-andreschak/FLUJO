import type { TalkPart } from './types';

/** So many parts may come before the result of a step does. After that the step counts as ended without one. */
const PARTS_BEFORE_RESULT = 100;
export const ENDED_WITHOUT_RESULT = 'This step had no result when the chat was brought in.';

/**
 * An AI only goes on with a talk in which the results of a step come right after it. The other apps write down what
 * happens as it happens: words of the person can stand between a step and its result.
 */
export async function* inOrder(parts: AsyncIterable<TalkPart>): AsyncGenerator<TalkPart> {
  const awaited = new Set<string>();
  let held: TalkPart[] = [];
  function* endOpenSteps(): Generator<TalkPart> {
    for (const step of awaited) yield { by: 'step', id: `${step}-ended`, step, text: ENDED_WITHOUT_RESULT };
    awaited.clear();
  }
  const isAwaited = (part: TalkPart) => part.by === 'step' && awaited.delete(part.step);

  function* next(isOver: boolean): Generator<TalkPart> {
    while (held.length > 0 && (awaited.size === 0 || isOver || held.length > PARTS_BEFORE_RESULT)) {
      yield* endOpenSteps();
      const part = held.shift()!;
      if (part.by === 'step') continue;
      yield part;
      if (part.by !== 'ai') continue;
      for (const { id } of part.steps) awaited.add(id);
      const results = held.filter(isAwaited);
      held = held.filter(other => !results.includes(other));
      yield* results;
    }
  }

  for await (const part of parts) {
    if (isAwaited(part)) yield part;
    else held.push(part);
    yield* next(false);
  }
  yield* next(true);
  yield* endOpenSteps();
}
