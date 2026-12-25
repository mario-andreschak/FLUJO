declare global {
  interface Window {
    /** What `startScript` asked for before the scripts of the page were here, by address. */
    flujoEarlyAnswers?: Record<string, Promise<Response>>;
  }
}

/** Asks, unless the page asked the same while it opened and got it. Every early answer is given out once. */
export function earlyAnswerOr(address: string, ask: () => Promise<Response>): Promise<Response> {
  const answers = window.flujoEarlyAnswers;
  const early = answers?.[address];
  if (!early) return ask();
  delete answers[address];
  return early.then(answer => (answer.ok ? answer : ask()), ask);
}
