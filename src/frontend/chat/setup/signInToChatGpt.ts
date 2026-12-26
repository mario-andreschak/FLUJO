import type { ChatGptSignInNow, ChatGptSignInStart, ChatGptSignInWay } from '@/shared/types/model/chatGptSignIn';
import { createAsking } from '../store/asking';
import { jsonOf, post } from './http';

const ADDRESS = '/api/model/codex/sign-in';
const { ask, pause } = createAsking();

/**
 * Signs in to ChatGPT on the computer FLUJO runs on. `onNow` hears how far it is until it is over, which `signal` and
 * leaving the page do too. Resolves with whether the person is signed in.
 */
export async function signInToChatGpt(
  way: ChatGptSignInWay,
  onNow: (now: ChatGptSignInNow) => void,
  signal: AbortSignal,
): Promise<boolean> {
  const { id, now } = await jsonOf<ChatGptSignInStart>(await fetch(ADDRESS, post({ way })));
  const leave = () => { void fetch(`${ADDRESS}/${id}`, { method: 'DELETE', keepalive: true }).catch(() => undefined); };
  window.addEventListener('pagehide', leave);
  try {
    let current = now;
    while (!signal.aborted) {
      onNow(current);
      if (current.state !== 'waiting') return current.state === 'signedIn';
      await pause(1, signal);
      current = await ask(async () => jsonOf<ChatGptSignInNow>(await fetch(`${ADDRESS}/${id}`, { cache: 'no-store' })), { signal });
    }
    return false;
  } catch (error) {
    if (!signal.aborted) throw error;
    return false;
  } finally {
    window.removeEventListener('pagehide', leave);
    leave();
  }
}
