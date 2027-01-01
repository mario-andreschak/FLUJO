const PARTS = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal', 'Headers'];

/** Node itself, outside the page a test lives in. */
export const nodeItself = () => (Buffer.constructor as FunctionConstructor)('return globalThis')() as typeof globalThis;

/** Node itself, outside the page a test lives in. */
export const nodeItself = () => (Buffer.constructor as FunctionConstructor)('return globalThis')() as typeof globalThis;

/** Node itself, outside the page a test lives in. */
export const nodeItself = () => (Buffer.constructor as FunctionConstructor)('return globalThis')() as typeof globalThis;

/** Node itself, outside the page a test lives in. */
export const nodeItself = () => (Buffer.constructor as FunctionConstructor)('return globalThis')() as typeof globalThis;

/**
 * For a test in which a page and a real FLUJO run side by side: FLUJO gets Node's own parts instead of those of the page.
 * They come in once. After a restart loads everything anew, they would take the place of the timers `realChatServer.ts`
 * watches, and the timers of the FLUJO that ended would go on.
 */
export function takeNodeParts(...more: string[]): void {
  const host = globalThis as unknown as Record<string, unknown>;
  if (host.__testHasNodeParts) return;
  host.__testHasNodeParts = true;
  const node = nodeItself() as unknown as typeof host;
  for (const name of Object.getOwnPropertyNames(node)) {
    if (!(name in host)) Object.defineProperty(host, name, Object.getOwnPropertyDescriptor(node, name)!);
  }
  for (const name of [...PARTS, ...more]) Object.defineProperty(host, name, { value: node[name], configurable: true, writable: true });
  (globalThis.performance as unknown as { markResourceTiming?: () => void }).markResourceTiming ??= () => undefined;
}
