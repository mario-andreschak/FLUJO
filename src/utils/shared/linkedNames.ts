const linkedName = /\[@((?:\\.|[^\]\\])+)\]\((\/[^)\s]+)\)/g;

/** Puts something else in place of every "[@Name](/address)", the words for something inside FLUJO. */
export function replaceLinkedNames(text: string, change: (name: string, words: string) => string): string {
  return text.replace(linkedName, (words, name: string) => change(name.replace(/\\(.)/g, '$1'), words));
}
