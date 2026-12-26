/** Names FLUJO gave steps nobody has named, also as the tool that passes the work on spells them. */
const GIVEN_NAMES = new Set([
  'process node', 'human step', 'subflow node', 'static node', 'signal node', 'start node', 'start', 'finish node', 'finish',
  'mcp node', 'resource node', 'trigger node', 'unknown node',
]);

/** What a person called a step, or nothing: the names FLUJO gives say nothing to them. */
export function ownStepName(name: unknown): string {
  const own = typeof name === 'string' ? name.trim() : '';
  return GIVEN_NAMES.has(own.toLowerCase()) ? '' : own;
}
