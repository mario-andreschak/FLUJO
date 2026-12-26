/** @jest-environment ./jest.environment.jsdom.cjs */
import { renderBrowserViewHtml } from '../../mcp-servers/browser/src/viewHtml';

const listeners = new Map<string, (message: { data: string }) => void>();
class EventSourceStandIn {
  addEventListener(name: string, listener: (message: { data: string }) => void) { listeners.set(name, listener); }
  close() { listeners.clear(); }
}

it('shows beside the address whether the page is protected', () => {
  Object.assign(window, { EventSource: EventSourceStandIn, fetch: () => new Promise(() => undefined) });
  window.history.replaceState(null, '', '?s=session&t=token&k=key');
  const view = new DOMParser().parseFromString(renderBrowserViewHtml(), 'text/html');
  const program = view.querySelector('script')!;
  program.remove();
  document.body.innerHTML = view.body.innerHTML;
  window.eval(program.textContent!);
  const lock = document.getElementById('security')!;
  const shows = (url: string) => {
    listeners.get('state')!({ data: JSON.stringify({ url }) });
    return lock.getAttribute('class');
  };

  expect(shows('https://example.com')).toBe('secure');
  expect(shows('http://example.com')).toBe('insecure');
  expect(shows('about:blank')).toBe('');
  expect(document.getElementById('favicon')!.style.visibility).toBe('hidden');
});
