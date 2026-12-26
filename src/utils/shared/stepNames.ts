/** Names FLUJO gave steps nobody has named, also as the tool that passes the work on spells them, with the kind they stand for. */
const GIVEN_NAMES = new Map<string, string>([
  ['process node', 'process'], ['human step', 'human'], ['subflow node', 'subflow'], ['static node', 'static'], ['signal node', 'signal'],
  ['start node', 'start'], ['start', 'start'], ['finish node', 'finish'], ['finish', 'finish'],
  ['mcp node', 'mcp'], ['resource node', 'resource'], ['trigger node', 'trigger'], ['unknown node', 'process'],
]);

export const kindOfGivenName = (name: string): string | undefined => GIVEN_NAMES.get(name.trim().toLowerCase());

/** What a person called a step, or nothing: the names FLUJO gives say nothing to them. */
export function ownStepName(name: unknown): string {
  const own = typeof name === 'string' ? name.trim() : '';
  return kindOfGivenName(own) ? '' : own;
}
