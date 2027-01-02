/**
 * For a test that uses whole pages of FLUJO as a person does, beside a real FLUJO. Import it first, as `pageBesideServer.ts`,
 * which it builds on.
 */
import { letPagesRun } from './pageBesideServer';
import { createElement, type ComponentType } from 'react';
import { configure, fireEvent, render, within } from '@testing-library/react';
import { FetchXmlHttpRequest } from './uploadRequest';
import { waitUntil, wordsOfPage } from './waitFor';

/**
 * A browser nobody has used yet. The page lives in it as it does for a person: with `act` around every press, React can
 * leave a part that loads at that moment waiting for good.
 */
export function newBrowser(): void {
  letPagesRun();
  configure({ defaultHidden: false, eventWrapper: press => press() });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  Element.prototype.scrollTo = () => undefined;
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  window.localStorage.clear();
  window.sessionStorage.clear();
}

/** Opens the page at this address, by its file below `src/app/`, in the whole frame of the app. */
export function openPage(file: string, address: string): void {
  window.history.replaceState(null, '', address);
  const { default: AppWrapper } = jest.requireActual<typeof import('@/frontend/components/AppWrapper')>('@/frontend/components/AppWrapper');
  const { default: Page } = jest.requireActual<{ default: ComponentType }>(`@/app/${file}`);
  render(createElement(AppWrapper, null, createElement(Page)));
}

export const pageSays = (words: string) =>
  waitUntil(() => wordsOfPage().includes(words), { waitingFor: `the page to say ${words}` });

/** Presses a button as soon as it can be pressed. */
export async function press(name: string | RegExp, part: HTMLElement = document.body): Promise<void> {
  const found = () => within(part).queryAllByRole('button', { name });
  await waitUntil(() => found().length === 1 && found()[0].matches(':enabled'), { waitingFor: `one button ${name} that can be pressed` });
  fireEvent.click(found()[0]);
}
