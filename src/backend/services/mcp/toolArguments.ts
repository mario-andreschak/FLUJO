import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

type Container = Record<string, unknown> | unknown[];
type Step = { value: unknown; into: Container; key: string | number } | { finished: object };

function invalid(): never {
  throw new McpError(ErrorCode.InvalidParams, 'Tool arguments must be JSON data');
}

function put(into: Container, key: string | number, value: unknown): void {
  Object.defineProperty(into, key, { value, configurable: true, enumerable: true, writable: true });
}

/** Everything directly inside a value, as steps that fill its copy. Accessors are refused, never run. */
function stepsInto(value: object, copy: Container): Step[] {
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== null && Object.getPrototypeOf(prototype) !== null) return invalid();
  const keys = Array.isArray(value) ? Array.from(value.keys()) : Object.keys(value);
  return keys.flatMap(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && 'value' in descriptor && descriptor.value !== undefined) return [{ value: descriptor.value, into: copy, key }];
    return descriptor && 'value' in descriptor && !Array.isArray(value) ? [] : invalid();
  });
}

/** JSON data crosses the boundary verbatim. Undefined object members are omitted. */
export function normalizeToolArguments(args: Record<string, unknown>): Record<string, unknown> {
  if (!args || Array.isArray(args)) return invalid();
  const result: { args?: Record<string, unknown> } = {};
  const copies = new Map<object, Container>();
  const open = new Set<object>();
  const steps: Step[] = [{ value: args, into: result, key: 'args' }];
  for (let step = steps.pop(); step; step = steps.pop()) {
    if ('finished' in step) { open.delete(step.finished); continue; }
    const { value, into, key } = step;
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) { put(into, key, value); continue; }
    if (typeof value !== 'object' || open.has(value)) return invalid();
    const known = copies.get(value);
    const copy: Container = known ?? (Array.isArray(value) ? [] : {});
    put(into, key, copy);
    if (known) continue;
    copies.set(value, copy);
    open.add(value);
    steps.push({ finished: value });
    for (const inner of stepsInto(value, copy).reverse()) steps.push(inner);
  }
  return result.args!;
}
