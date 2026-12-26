/**
 * Signing in with ChatGPT on the computer FLUJO runs on, through the Codex program itself. Codex keeps the sign-in.
 *
 * Routes: POST /api/model/codex/sign-in, GET and DELETE /api/model/codex/sign-in/<id>.
 */

/**
 * `browser`: OpenAI's page comes back to the computer FLUJO runs on, so it has to be opened there.
 * `code`: OpenAI's page can be opened anywhere, and the person types a code there.
 */
export type ChatGptSignInWay = 'browser' | 'code';

/**
 * - `notFinished`: Codex or OpenAI ended it, for example because the person said no or took too long.
 * - `notStarted`: Codex could not begin.
 * - `keychain`: Codex is set to keep its sign-in where FLUJO cannot use it.
 * - `gone`: nobody knows it any more, for example because FLUJO was restarted.
 */
export type ChatGptSignInEnd = 'notFinished' | 'notStarted' | 'keychain' | 'gone';

export type ChatGptSignInNow =
  | { state: 'waiting'; way: 'browser'; address: string }
  | { state: 'waiting'; way: 'code'; address: string; code: string }
  | { state: 'signedIn' }
  /** `details` are the words of Codex. */
  | { state: 'ended'; reason: ChatGptSignInEnd; details?: string };

/** POST /api/model/codex/sign-in with `{ way }`. The other routes know this window by `id`. */
export interface ChatGptSignInStart {
  id: string;
  now: ChatGptSignInNow;
}
