/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../helpers/pageBesideServer';
import { bashListResources } from '../../../mcp-servers/bash/src/resources';
import { browserListResources, renderBrowserAppHtml } from '../../../mcp-servers/browser/src/resources';
import { FILESYSTEM_APP_URI, filesystemListResources, filesystemReadResource } from '../../../mcp-servers/filesystem/src/resources';
import { offeredBy } from '@/frontend/appViews/asking';
import { viewInWords } from '@/frontend/utils/shippedApps';
import { isMcpAppMimeType } from '@/shared/utils/mcpApps';
import { catalogs } from '../../helpers/catalogs';
import { waitUntil } from '../../helpers/waitFor';

interface Message { id?: number | string; method?: string; params?: { name?: string } }
const shipped = { bash: bashListResources(), browser: browserListResources(), filesystem: filesystemListResources() };
const views = Object.entries(shipped).flatMap(([serverName, { resources }]) => (
  resources.filter(({ mimeType }) => isMcpAppMimeType(mimeType)).map(view => ({ serverName, ...view }))
));
const inGerman = (key: keyof typeof catalogs.de) => catalogs.de[key];

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

/** A view in a page that answers it as FLUJO does. */
async function openView(html: string, hostContext: object) {
  const frame = document.body.appendChild(document.createElement('iframe'));
  const view = frame.contentWindow!;
  const asked: Message[] = [];
  const tell = (message: object) => view.postMessage({ jsonrpc: '2.0', ...message }, '*');
  const hear = ({ data }: MessageEvent<Message>) => {
    asked.push(data);
    if (data.method === 'ui/initialize') tell({ id: data.id, result: { hostContext } });
  };
  window.addEventListener('message', hear);
  closes.push(() => {
    window.removeEventListener('message', hear);
    frame.remove();
  });
  const has = (part: (message: Message) => boolean, waitingFor: string) => waitUntil(() => asked.some(part), { waitingFor });
  view.document.write(html);
  view.document.close();
  await has(({ method }) => method === 'ui/notifications/initialized', 'the view to begin');
  return {
    page: view.document,
    /** What FLUJO answers when the view opens the browser. */
    browserOpens: async (answer: object) => {
      const isOpening = ({ params }: Message) => params?.name === 'browser_open';
      await has(isOpening, 'the browser to be opened');
      tell({ id: asked.find(isOpening)!.id, ...answer });
    },
    /** Whether it still says that it opens. */
    isOpening: () => view.getComputedStyle(view.document.querySelector('[role="status"]')!).display !== 'none',
    /** The surroundings of the view changed, and it has heard it. */
    surroundings: async (params: object) => {
      const id = crypto.randomUUID();
      tell({ method: 'ui/notifications/host-context-changed', params });
      tell({ id, method: 'ping' });
      await has(message => message.id === id, 'the view to hear it');
    },
    saysByItself: (data: object) => {
      const { contentWindow } = view.document.querySelector('iframe')!;
      view.dispatchEvent(new MessageEvent('message', { source: contentWindow, data: { source: 'flujo-browser-view', ...data } }));
    },
  };
}

describe('the views that come with FLUJO', () => {
  it.each(views.map(view => [view.uri, view] as const))('%s has words of its own in the language of the person, also on another machine', (_uri, view) => {
    for (const serverName of [view.serverName, `${view.serverName} · Laptop`]) {
      const { name, description } = viewInWords({ ...view, serverName }, inGerman);
      expect([name, description]).not.toContain(view.name);
      expect(Object.values(catalogs.de)).toEqual(expect.arrayContaining([name, description]));
    }
  });

  it('do not lend their words to another app, and only tools that say something to a person are offered', () => {
    const tools = [
      { name: 'show', inputSchema: { type: 'object' as const } },
      { name: 'redraw', inputSchema: { type: 'object' as const }, _meta: { ui: { visibility: ['app'] } } },
    ];
    const [own] = views;
    const other = { ...own, serverName: 'Somebody else' };
    expect(viewInWords(other, inGerman)).toEqual(other);
    expect(offeredBy(other, tools).map(({ name }) => name)).toEqual(['show']);
    expect(offeredBy(own, tools)).toEqual([]);
  });

  it.each([
    ['files', () => (filesystemReadResource(FILESYSTEM_APP_URI).data!.contents[0] as { text: string }).text],
    ['the browser', () => renderBrowserAppHtml()],
  ])('%s keep the colors of FLUJO when something else around them changes', async (_name, html) => {
    const { page, surroundings } = await openView(html(), { theme: 'dark', locale: 'en' });
    const { dataset } = page.documentElement;
    expect(dataset.theme).toBe('dark');
    await surroundings({ containerDimensions: { maxWidth: 500 } });
    await surroundings({ displayMode: 'pip' });
    expect(dataset.theme).toBe('dark');
    await surroundings({ theme: 'light' });
    expect(dataset.theme).toBe('light');
  });

  const gateway = { origin: 'http://127.0.0.1:1', token: 'one' };

  it('the browser says in the language of FLUJO that it opens, until it is there', async () => {
    const { page, browserOpens, isOpening, surroundings, saysByItself } = await openView(renderBrowserAppHtml(gateway), { locale: 'de' });
    const words = () => page.querySelector('[role="status"]')!.textContent;
    expect(words()).toMatch(/^Der Browser wird geöffnet….*heruntergeladen/);
    expect(isOpening()).toBe(true);
    await surroundings({ locale: 'zh-CN' });
    expect(words()).toMatch(/^正在打开浏览器…/);
    await browserOpens({ result: { structuredContent: { sessionId: 'one' }, _meta: { flujo: { gatewaySessionToken: 'two' } } } });
    await waitUntil(() => page.querySelector('iframe')!.src.startsWith(gateway.origin), { waitingFor: 'the live picture' });
    expect(isOpening()).toBe(true);
    saysByItself({ type: 'ready' });
    expect(isOpening()).toBe(false);
  });

  it('the browser says why it cannot open instead of opening for ever', async () => {
    const { page, browserOpens, isOpening } = await openView(renderBrowserAppHtml(gateway), { locale: 'de' });
    await browserOpens({ error: { message: 'No room for a browser.' } });
    await waitUntil(() => page.body.textContent!.includes('No room for a browser.'), { waitingFor: 'the reason' });
    expect(isOpening()).toBe(false);
  });
});
