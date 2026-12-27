import { formatList, type TranslationValues } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { pageHasWords, pageLocale, pageWords } from '@/frontend/i18n/pageWords';
import type { ProblemValues } from '@/shared/refusal';

type Answer = Readonly<Record<string, unknown>>;

const isRecord = (value: unknown): value is Answer => typeof value === 'object' && value !== null;
const firstText = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string' && value !== '');

/**
 * The parts of an answer that say why. Routes for other programs put them into `error`, the ones about machines into
 * `problem`, and the ones for apps call the code `errorCode`.
 */
function reasonIn(answer: unknown): Answer {
  if (!isRecord(answer)) return { error: answer };
  const inner = [answer.problem, answer.error].find(isRecord);
  return inner ? { ...answer, ...inner, ...(isRecord(inner.refusal) && inner.refusal), error: undefined } : answer;
}

const codeIn = ({ code, errorCode }: Answer) => firstText(code, errorCode);

/** The reason FLUJO names in an answer, as a sentence in the language of the page. Nothing when it names none the page knows. */
export function toldReason(answer: unknown): string | undefined {
  const reason = reasonIn(answer);
  const code = codeIn(reason);
  const keys = [[`problem.${code}`], [`fleet.problemCode.${code}`, `fleet.problemCode.${code}.action`]]
    .find(([key]) => pageHasWords(key));
  if (!keys) return undefined;
  const values = Object.entries((reason.values ?? {}) as ProblemValues)
    .map(([name, value]) => [name, typeof value === 'object' ? formatList(pageLocale(), value) : value]);
  return keys.map((key) => pageWords(key as TranslationKey, Object.fromEntries(values) as TranslationValues)).join(' ');
}

const byStatus: Readonly<Record<number, TranslationKey>> = {
  403: 'refused.notAllowed',
  404: 'chat.page.notThereAnyMore',
  409: 'chat.page.changedMeanwhile',
  410: 'chat.page.notThereAnyMore',
  423: 'keys.locked',
  429: 'refused.tooMany',
  502: 'chat.page.notReached',
  503: 'chat.page.notReached',
  504: 'chat.page.notReached',
  507: 'refused.diskFull',
};

/** Stands between the two parts of a reason. No program writes it, so any other text is only the words of a program. */
const PARTS = '\u2028';

/** Why something did not work, as one text: a sentence for the person, which may be empty, and the words of the program. */
export const reasonText = (says = '', details = '') => `${says}${PARTS}${details}`;

/** Something did not work, and the page has a sentence for it. The message is a reason that `reasonParts` takes apart. */
export class ToldError extends Error {
  constructor(says?: string, details?: string) {
    super(reasonText(says, details));
    this.name = new.target.name;
  }
}

/** FLUJO said no. */
export class RequestError extends ToldError {
  readonly code?: string;
  /** The sentence for the reason FLUJO named. */
  readonly told?: string;
  /** The words of the program. */
  readonly words: string;

  /** `answer` is what FLUJO sent, or only its words. */
  constructor(readonly answer: unknown, readonly status: number) {
    const reason = reasonIn(answer);
    const told = toldReason(answer);
    const detail = firstText(reason.detail);
    const words = firstText(reason.error, [reason.message, detail && `(${detail})`, reason.action].filter(Boolean).join(' ')) ?? `HTTP ${status}`;
    const general = byStatus[status];
    super(told ?? (general && pageWords(general)), told ? detail : words);
    this.code = codeIn(reason);
    this.told = told;
    this.words = words;
  }
}

/** A sentence for the person, and the words of the program that belong behind "Details". */
export function reasonParts(reason: string): { says?: string; details?: string } {
  const [first, second] = reason.split(PARTS);
  return second === undefined ? { details: first || undefined } : { says: first || undefined, details: second || undefined };
}

/** What each browser says when FLUJO cannot be reached. Any other TypeError is a fault in the page. */
const isNotReached = (error: unknown): error is TypeError =>
  error instanceof TypeError && /fetch|network|load failed|connect/i.test(error.message);

/** Why something did not work, for `reasonParts`: from an error, from a `Refusal` in an answer, or a reason as it is. */
export function reasonOf(error: unknown): string {
  if (isNotReached(error)) return reasonText(pageWords('chat.page.notReached'), error.message);
  if (error instanceof ToldError) return error.message;
  if (isRecord(error) && !(error instanceof Error)) return new RequestError(error, 0).message;
  return error instanceof Error ? error.message : String(error);
}

/** Several reasons as one: every sentence for the person, and what the programs wrote. */
export function reasonOfAll(errors: readonly unknown[]): string {
  const parts = errors.map((error) => reasonParts(reasonOf(error)));
  const all = (part: 'says' | 'details', between: string) => [...new Set(parts.flatMap(({ [part]: text }) => text ?? []))].join(between);
  return reasonText(all('says', ' '), all('details', '\n'));
}

/** What FLUJO answers, or the reason it says no. */
export async function answerOf<Value>(response: Response): Promise<Value> {
  if (response.status === 204) return undefined as Value;
  const answer: unknown = await response.json().catch((error: Error) => {
    if (error.name !== 'SyntaxError') throw error;
  });
  if (!response.ok || answer === undefined) throw new RequestError(answer, response.status);
  return answer as Value;
}

/** Why FLUJO said no, or nothing when it did what was asked. */
export const refusalIn = async (response: Response): Promise<string | undefined> =>
  answerOf(response).then(() => undefined, reasonOf);

export async function request<Value>(address: string, method = 'GET', body?: unknown): Promise<Value> {
  return answerOf(await fetch(address, {
    method,
    cache: 'no-store',
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  }));
}
