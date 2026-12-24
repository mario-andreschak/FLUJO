const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** A link or a form carries numbers and yes or no as text; the tool gets what it asks for. */
export function typedArguments(schema: unknown, values: Record<string, unknown>): Record<string, unknown> {
  const properties = recordOf(recordOf(schema)?.properties) ?? {};
  return Object.fromEntries(Object.entries(values).map(([name, value]) => {
    const type = Object.hasOwn(properties, name) ? recordOf(properties[name])?.type : undefined;
    if (typeof value !== 'string') return [name, value];
    if ((type === 'number' || type === 'integer') && value.trim() && Number.isFinite(Number(value))) return [name, Number(value)];
    if (type === 'boolean' && (value === 'true' || value === 'false')) return [name, value === 'true'];
    return [name, value];
  }));
}
