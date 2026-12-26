import { useEffect, type RefObject } from 'react';

function restTheOthers(place: HTMLElement): Element[] {
  const resting: Element[] = [];
  for (let own: HTMLElement = place; own !== document.body && own.parentElement; own = own.parentElement) {
    for (const other of own.parentElement.children) {
      if (other === own || other.hasAttribute('inert')) continue;
      other.toggleAttribute('inert', true);
      resting.push(other);
    }
  }
  return resting;
}

/**
 * While something that cannot move into a sheet covers the page, keyboard and screen reader stay in it. Afterwards they
 * are back where they were. What opens over it later stays in reach.
 */
export function useIsAlone(place: RefObject<HTMLElement | null>, isAlone: boolean): void {
  useEffect(() => {
    const { current } = place;
    if (!isAlone || !current) return undefined;
    const before = document.activeElement;
    const resting = restTheOthers(current);
    current.focus({ preventScroll: true });
    return () => {
      for (const other of resting) other.toggleAttribute('inert', false);
      const { activeElement } = document;
      const isLeft = activeElement === document.body || current.contains(activeElement);
      if (isLeft && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [place, isAlone]);
}
