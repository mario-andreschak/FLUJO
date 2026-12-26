import { exchangeAddress, layOnTop } from '@/frontend/utils/onTop';

it('has the exchanged address in place before anybody else hears of the step back', async () => {
  window.history.replaceState({}, '', '/mcp?add=menu');
  const heard = new Promise<string>(resolve => {
    window.addEventListener('popstate', () => resolve(window.location.search), { once: true });
  });
  layOnTop(() => undefined);
  exchangeAddress('/mcp?server=files', {});
  window.history.back();
  expect(await heard).toBe('?server=files');
});
