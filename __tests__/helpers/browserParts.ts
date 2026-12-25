/** The parts of a browser that jsdom does not have and the chat page uses. */
export function letTheBrowserMeasure() {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
  global.CSS = { escape: (text: string) => text } as typeof CSS;
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.animate = () => ({}) as Animation;
}

/** What a text file on the page says. */
export const wordsOf = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsText(blob);
});
