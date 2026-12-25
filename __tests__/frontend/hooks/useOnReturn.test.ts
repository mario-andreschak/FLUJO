import { renderHook } from '@testing-library/react';
import { useOnReturn } from '@/frontend/hooks/useOnReturn';

let visibility: DocumentVisibilityState = 'visible';
beforeEach(() => { visibility = 'visible'; jest.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility); });

const says = (target: EventTarget, name: string) => target.dispatchEvent(new Event(name));
const seen = (state: DocumentVisibilityState) => { visibility = state; says(document, 'visibilitychange'); };

it('calls once each time the person comes back, whatever the browser says about it', () => {
  const back = jest.fn();
  const { unmount } = renderHook(() => useOnReturn(back));
  expect(back).not.toHaveBeenCalled();

  says(window, 'blur');
  seen('hidden');
  expect(back).not.toHaveBeenCalled();
  seen('visible');
  says(window, 'focus');
  expect(back).toHaveBeenCalledTimes(1);

  says(window, 'blur');
  says(window, 'focus');
  expect(back).toHaveBeenCalledTimes(2);

  seen('hidden');
  seen('visible');
  expect(back).toHaveBeenCalledTimes(3);

  says(window, 'blur');
  unmount();
  says(window, 'focus');
  expect(back).toHaveBeenCalledTimes(3);
});

it('also calls when somebody goes on, a while later, in a window that could be seen all the time', () => {
  const back = jest.fn();
  renderHook(() => useOnReturn(back));
  const at = (name: string, target: EventTarget, timeStamp: number) =>
    target.dispatchEvent(Object.defineProperty(new Event(name), 'timeStamp', { value: timeStamp }));
  at('visibilitychange', document, 5_000);
  at('focus', window, 5_020);
  expect(back).toHaveBeenCalledTimes(1);
  at('focus', window, 90_000);
  expect(back).toHaveBeenCalledTimes(2);
});
