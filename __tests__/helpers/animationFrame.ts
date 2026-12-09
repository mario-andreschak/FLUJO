import { act } from '@testing-library/react';

/**
 * Resolve once the next animation frame has run, inside act (#1627). Frame
 * callbacks run in the order they were requested, so every frame the component
 * asked for before this call has run by then. Await it before checking that
 * something a component does on its next frame (such as focusing a field)
 * did not happen.
 */
export const afterNextFrame = () => act(() => new Promise<void>(resolve => {
  requestAnimationFrame(() => resolve());
}));
