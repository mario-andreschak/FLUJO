/** @jest-environment node */
import { answeredBy } from '@/frontend/services/pageBuild';

it('loads the page again when another version of FLUJO answers, and only then', () => {
  const reload = jest.fn();
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { reload } } });
  answeredBy(undefined);
  answeredBy('3.51.4 one');
  answeredBy('3.51.4 one');
  answeredBy(undefined);
  expect(reload).not.toHaveBeenCalled();
  answeredBy('3.52.0 3.52.0-ab12');
  expect(reload).toHaveBeenCalledTimes(1);
  Reflect.deleteProperty(globalThis, 'window');
});
