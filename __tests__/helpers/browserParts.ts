import { screen } from '@testing-library/react';

/** The parts of a browser that jsdom does not have and the chat page uses. */
export function letTheBrowserMeasure() {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  global.PerformanceObserver = class {
    observe() {}
    disconnect() {}
  } as never;
  global.CSS = { escape: (text: string) => text } as typeof CSS;
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.animate = () => ({}) as Animation;
}

/** The fields with this name that a person can reach, so none in a window that has just closed. */
export const fieldsInReach = (name: string | RegExp) => screen.queryAllByLabelText<HTMLInputElement>(name).filter(field => !field.closest('[aria-hidden="true"]'));

/** What a text file on the page says. */
export const wordsOf = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});

/** An answer of the server, as `fetch` gives it. */
export const answerOf = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  headers: new Headers({ 'Content-Type': 'application/json' }),
  json: async () => body,
  text: async () => JSON.stringify(body),
}) as Response;
