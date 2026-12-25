import { useEffect } from 'react';

const PRESSABLE = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="option"], [role="switch"], [role="tab"]';
/** A hand that holds still moves the pointer by a few pixels at most. */
const STILL_PX = 5;

/**
 * A press counts for the button it began on, also when something arrived above and the button slid away before the
 * release. The browser sends such a click to what the old and the new place have in common, where it does nothing.
 * Somebody who moves the pointer away on purpose still presses nothing.
 */
export function useMovedPresses(): void {
  useEffect(() => {
    let pressed: { on: HTMLElement; x: number; y: number } | undefined;
    const press = ({ target, button, clientX: x, clientY: y }: PointerEvent) => {
      const on = button === 0 && target instanceof Element ? target.closest<HTMLElement>(PRESSABLE) : null;
      pressed = on ? { on, x, y } : undefined;
    };
    const click = (event: MouseEvent) => {
      const { target, detail, clientX, clientY } = event;
      if (detail === 0 || !pressed) return;
      const { on, x, y } = pressed;
      pressed = undefined;
      const missedIt = target instanceof Node && target !== on && target.contains(on);
      if (!missedIt || Math.hypot(clientX - x, clientY - y) > STILL_PX) return;
      event.preventDefault();
      event.stopPropagation();
      on.click();
    };
    window.addEventListener('pointerdown', press, true);
    window.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('pointerdown', press, true);
      window.removeEventListener('click', click, true);
    };
  }, []);
}
