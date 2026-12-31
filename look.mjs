import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'patchright';
const media = ['--autoplay-policy=no-user-gesture-required'];
const ways = {
  'chrome': { channel: 'chrome' },
  'chrome, no gpu': { channel: 'chrome', args: ['--disable-gpu'] },
  'chrome, swiftshader': { channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  'chrome, angle gl': { channel: 'chrome', args: ['--use-angle=gl'] },
  'chrome, angle metal': { channel: 'chrome', args: ['--use-angle=metal'] },
  'chrome, window': { channel: 'chrome', headless: false },
  'chrome, window far away': { channel: 'chrome', headless: false, args: ['--window-position=-32000,-32000', '--window-size=1280,720'] },
  'chrome, window minimized': { channel: 'chrome', headless: false, args: ['--start-minimized'] },
  'chromium': { channel: 'chromium' },
};
const said = (work) => work.then((p) => `PICTURE ${p.length ?? p.data.length}`, (e) => String(e.message).split('\n')[0].slice(0, 170));
for (const [name, { args = [], ...options }] of Object.entries(ways)) {
  let context;
  try {
    context = await chromium.launchPersistentContext(mkdtempSync(path.join(os.tmpdir(), 'look-')), { headless: true, viewport: { width: 1280, height: 720 }, ...options, args: [...media, ...args] });
    console.log(`LOOK ${name} | ${context.browser()?.version() ?? ''} | pages ${context.pages().length}`);
    const first = await context.newPage();
    console.log(`LOOK ${name} | first page | ${await said(first.screenshot({ timeout: 60000 }))}`);
    const second = await context.newPage();
    for (const [which, page] of [['second page', second], ['first page, behind', first]]) {
      for (let n = 1; n <= 8; n++) {
        const at = Date.now();
        const answer = await said(page.screenshot({ type: 'png', timeout: 60000 }));
        console.log(`LOOK ${name} | ${which} | try ${n} | ${Date.now() - at} ms | ${answer}`);
        if (answer.startsWith('PICTURE')) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    await first.bringToFront();
    console.log(`LOOK ${name} | first page, to the front | ${await said(first.screenshot({ timeout: 60000 }))}`);
    const cdp = await context.newCDPSession(second);
    for (const params of [{ format: 'png' }, { format: 'png', fromSurface: false }]) console.log(`LOOK ${name} | second, cdp ${JSON.stringify(params)} | ${await said(cdp.send('Page.captureScreenshot', params))}`);
    await second.setContent('<body style="background:teal"><h1>Hello</h1>');
    console.log(`LOOK ${name} | second with content | ${await said(second.screenshot({ timeout: 60000 }))}`);
  } catch (error) { console.log(`LOOK ${name} | ${String(error.message).split('\n')[0].slice(0, 200)}`); }
  finally { await context?.close().catch(() => {}); }
}
