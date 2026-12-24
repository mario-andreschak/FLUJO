// jsdom-project setup (setupFilesAfterEnv).
//
// Registers @testing-library/jest-dom's custom matchers (toBeInTheDocument,
// toHaveTextContent, ...) for the component/render tests that run under the
// jsdom project. See issue #176 for why the jsdom project exists.
import '@testing-library/jest-dom';
import { TransformStream } from 'node:stream/web';
import { deserialize, serialize } from 'node:v8';

// SDK2 loads eventsource-parser's browser stream adapter during import. jsdom
// does not supply this platform API; use the supported Node runtime's version.
if (typeof globalThis.TransformStream === 'undefined') {
  Object.defineProperty(globalThis, 'TransformStream', { value: TransformStream, configurable: true, writable: true });
}
// Browsers have EventSource; jsdom does not. This one never says a word; a test that wants words puts in its own.
if (typeof globalThis.EventSource === 'undefined') {
  class SilentEventSource extends EventTarget { close(): void { /* nothing to close */ } }
  Object.defineProperty(globalThis, 'EventSource', { value: SilentEventSource, configurable: true, writable: true });
}
// Browsers and Node both read a Blob with a promise; jsdom has only the older FileReader for it.
Blob.prototype.arrayBuffer ??= function arrayBuffer(this: Blob) {
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(this);
  });
};
// Browsers and Node both have structuredClone; jsdom does not.
if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', { value: <T,>(value: T): T => deserialize(serialize(value)) as T, configurable: true, writable: true });
}
