/**
 * Whether several people sign in to this FLUJO is remembered twice: in the list
 * of people (`<data>/accounts/accounts.json`) and in a small note beside the
 * workspaces. A list that is gone is therefore never mistaken for a FLUJO where
 * nobody ever turned sign-in on. The note names no people and holds no secret.
 *
 * The app and the terminal command (`scripts/accounts-cli.mjs`) both judge with
 * these rules.
 */

/** Lies in `<data>/workspaces/`, so it stays where the work of the people stays. */
export const SIGN_IN_NOTE_FILE = '.sign-in.json';

/**
 * @typedef {object} SignInNote
 * @property {1} version
 * @property {'on' | 'off'} signIn
 * @property {number} since
 * @property {string | null} list Tells which list the note belongs to: the id of its first person. When that person is taken off the list, the note names the next one.
 * @property {number} revision How far the list had come when sign-in was turned on or off.
 *
 * @typedef {{ enabled: boolean, revision: number, users: ReadonlyArray<{ id: string }> }} PeopleList
 * @typedef {'missing' | 'damaged' | 'other'} PeopleListProblem
 */

/** A note nobody can read still says that sign-in was on; which list it belonged to is lost. */
const UNREADABLE = Object.freeze({ version: 1, signIn: 'on', since: 0, list: null, revision: 0 });

/**
 * @param {unknown} value
 * @returns {SignInNote}
 */
function noteIn(value) {
  const note = /** @type {Partial<SignInNote> | null} */ (value && typeof value === 'object' ? value : null);
  const isNote = note?.version === 1 && (note.signIn === 'on' || note.signIn === 'off')
    && (note.list === null || typeof note.list === 'string') && Number.isSafeInteger(note.revision);
  return isNote ? /** @type {SignInNote} */ (note) : UNREADABLE;
}

/**
 * @param {string | null} text What the file holds; null when there is none.
 * @returns {SignInNote | null}
 */
export function parseSignInNote(text) {
  if (text === null) return null;
  try { return noteIn(JSON.parse(text)); } catch { return UNREADABLE; }
}

/**
 * @param {PeopleList | null} list
 * @param {number} now
 * @returns {SignInNote}
 */
export function signInNoteFor(list, now) {
  return { version: 1, signIn: list?.enabled ? 'on' : 'off', since: now, list: list?.users[0]?.id ?? null, revision: list?.revision ?? 0 };
}

/**
 * Every change makes the list newer than all that came before it, also when an older copy was put back.
 *
 * @param {PeopleList | null} list
 * @param {SignInNote | null} note
 */
export function nextRevision(list, note) {
  return Math.max(list?.revision ?? 0, note?.revision ?? 0) + 1;
}

/**
 * @param {SignInNote | null} note
 * @param {PeopleList} list
 */
export function noteFits(note, list) {
  return list.enabled ? note?.signIn === 'on' && note.list === list.users[0].id : note?.signIn !== 'on';
}

/**
 * @param {SignInNote | null} note
 * @param {{ users: ReadonlyArray<{ id: string }> }} list
 */
export function isAboutAnotherList(note, list) {
  return note?.signIn === 'on' && note.list !== null && !list.users.some(user => user.id === note.list);
}

/**
 * What stands in the way of signing in, or null when list and note agree. The
 * list decides whenever it can be the one the note is about. A list that says
 * "off" can only be that when it is newer than the moment sign-in was turned on.
 *
 * @param {PeopleList | null} list
 * @param {boolean} isUnreadable Something lies where the list belongs, but it is no list.
 * @param {SignInNote | null} note
 * @returns {PeopleListProblem | null}
 */
export function peopleListProblem(list, isUnreadable, note) {
  if (!list && isUnreadable) return 'damaged';
  if (note?.signIn !== 'on') return null;
  if (!list) return 'missing';
  return isAboutAnotherList(note, list) || (!list.enabled && list.revision <= note.revision) ? 'other' : null;
}
