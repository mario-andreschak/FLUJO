/** The app of the café on the pictures: a board, the sales and the guests, each as a page of its own. */
export const BOARD = 'cafe-board';

const CARDS = {
  'To do': [['Buy beans and filters', 'Sam, until Thursday'], ['Print the recipe cards', 'Eight and two to spare'], ['Ask the roastery about decaf', 'Needs two days’ notice']],
  'At work': [['Plan for the ninety minutes', 'Workshop planner'], ['Invitations', 'Wait until you say yes']],
  Done: [['Reserve the room', 'Saturday from ten o’clock'], ['Eight guests have a place', 'One needs decaf'], ['Borrow two scales', 'From the shop next door']],
};
const CUPS = { Mon: 84, Tue: 91, Wed: 88, Thu: 103, Fri: 126, Sat: 158, Sun: 117 };
const GUESTS = [
  ['Ana', 'Paid'], ['Ben', 'Paid'], ['Chloe', 'Paid · decaf'], ['Dev', 'Paid'], ['Emil', 'Pays there'], ['Fatou', 'Paid'], ['Grace', 'Pays there'], ['Hugo', 'Paid'],
];

const board = `<h1>Workshop on Saturday</h1><div class="columns">${Object.entries(CARDS).map(([column, cards]) => `<section>
<h2>${column}<span>${cards.length}</span></h2>${cards.map(([what, more]) => `<article><strong>${what}</strong><small>${more}</small></article>`).join('')}</section>`).join('')}</div>`;

const most = Math.max(...Object.values(CUPS));
const sales = `<h1>Cups of coffee this week</h1><p>${Object.values(CUPS).reduce((sum, cups) => sum + cups)} cups. Saturday was the best day.</p>
<div class="bars">${Object.entries(CUPS).map(([day, cups]) => `<div title="${day}: ${cups} cups"><b>${cups}</b><i style="height:${Math.round(150 * cups / most)}px"></i><small>${day}</small></div>`).join('')}</div>`;

const guests = `<h1>Guests on Saturday</h1><p>All eight places are taken.</p><ul>${GUESTS.map(([name, says]) => `<li><strong>${name}</strong><small>${says}</small></li>`).join('')}</ul>`;

export const VIEWS = {
  [`ui://${BOARD}/board`]: { name: 'Board', description: 'What is to do, at work and done for the next workshop.', tool: 'show_board', title: 'Show the board', page: board },
  [`ui://${BOARD}/sales`]: { name: 'Sales', description: 'How many cups went over the counter each day.', tool: 'show_sales', title: 'Show the sales', page: sales },
  [`ui://${BOARD}/guests`]: { name: 'Guests', description: 'Who comes on Saturday, and what they need.', tool: 'show_guests', title: 'Show the guests', page: guests },
};

const pageOf = ({ name, page }) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title>
<style>
:root{color-scheme:light;--ground:#fff;--card:#f6f6f9;--text:#191919;--quiet:#5f6068;--line:#e3e3ea;--bar:#257de0}
:root[data-theme="dark"]{color-scheme:dark;--ground:#191919;--card:#26262b;--text:#efefef;--quiet:#a6a6ad;--line:#3a3a41;--bar:#338ced}
*{box-sizing:border-box}body{margin:0;padding:16px 18px;background:var(--ground);color:var(--text);font:14px/1.45 "Segoe UI",Arial,sans-serif}
h1{margin:0 0 12px;font-size:17px}h2{display:flex;justify-content:space-between;margin:0 0 8px;font-size:13px;color:var(--quiet)}p{margin:0 0 14px;color:var(--quiet)}small{display:block;color:var(--quiet);font-size:12px}
.columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}article{margin-bottom:8px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}strong{font-weight:600}
.bars{display:flex;align-items:flex-end;justify-content:space-between;padding:0 12px}.bars div{text-align:center}.bars b{display:block;margin-bottom:4px;font-weight:600;font-size:12px}
.bars i{display:block;width:24px;margin:0 auto 6px;border-radius:4px 4px 0 0;background:var(--bar)}
ul{margin:0;padding:0;list-style:none}li{display:flex;align-items:center;justify-content:space-between;height:32px;border-top:1px solid var(--line)}
</style>${page}
<script>
const post = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const wears = context => { if (context?.theme) document.documentElement.dataset.theme = context.theme; };
addEventListener('message', ({ source, data }) => {
  if (source !== parent || data?.jsonrpc !== '2.0') return;
  if (data.id === 1 && data.result) {
    wears(data.result.hostContext);
    post({ method: 'ui/notifications/initialized', params: {} });
    post({ method: 'ui/notifications/size-changed', params: { height: document.documentElement.scrollHeight } });
  }
  if (data.method === 'ui/notifications/host-context-changed') wears(data.params);
  if (data.method === 'ping' || data.method === 'ui/resource-teardown') post({ id: data.id, result: {} });
});
post({ id: 1, method: 'ui/initialize', params: {
  appInfo: { name: '${name}', version: '1.0.0' }, protocolVersion: '2026-01-26', appCapabilities: { availableDisplayModes: ['inline', 'pip', 'fullscreen'] },
} });
</script></html>`;

const mimeType = 'text/html;profile=mcp-app';

/** What the app answers, or nothing when it is asked for something any app of the stand-ins answers alike. */
export function askBoard(method, params) {
  switch (method) {
    case 'initialize':
      return {
        protocolVersion: params?.protocolVersion, serverInfo: { name: BOARD, version: '1.0.0' },
        capabilities: { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } },
      };
    case 'tools/list':
      return { tools: Object.entries(VIEWS).map(([uri, { tool, title, description }]) => ({
        name: tool, title, description, annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: {} }, _meta: { ui: { resourceUri: uri } },
      })) };
    case 'tools/call': {
      const view = Object.values(VIEWS).find(({ tool }) => tool === params?.name);
      return { content: [{ type: 'text', text: view ? view.description : `There is no tool "${params?.name}".` }], ...(view ? {} : { isError: true }) };
    }
    case 'resources/list':
      return { resources: Object.entries(VIEWS).map(([uri, { name, description }]) => ({ uri, name, description, mimeType })) };
    case 'resources/templates/list': return { resourceTemplates: [] };
    case 'resources/read': {
      const view = VIEWS[params?.uri];
      return { contents: view ? [{ uri: params.uri, mimeType, text: pageOf(view) }] : [] };
    }
    default: return undefined;
  }
}
