import { chromium } from 'patchright';
const ways = {
  'full browser': { channel: 'chromium' },
  'full, no gpu': { channel: 'chromium', args: ['--disable-gpu'] },
  'full, no gpu compositing': { channel: 'chromium', args: ['--disable-gpu-compositing'] },
  'full, swiftshader': { channel: 'chromium', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] },
  'full, angle gl': { channel: 'chromium', args: ['--use-angle=gl'] },
  'full, angle metal': { channel: 'chromium', args: ['--use-angle=metal'] },
  'small browser': {},
};
const said = (work) => work.then((p) => `PICTURE ${p.length ?? p.data.length}`, (e) => String(e.message).split('\n')[0].slice(0, 170));
for (const [name, options] of Object.entries(ways)) {
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...options });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    for (let n = 1; n <= 8; n++) {
      const at = Date.now();
      const answer = await said(page.screenshot({ type: 'png', timeout: 60000 }));
      console.log(`LOOK ${name} | try ${n} | ${Date.now() - at} ms | ${answer}`);
      if (answer.startsWith('PICTURE')) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const cdp = await context.newCDPSession(page);
    for (const params of [{ format: 'png' }, { format: 'png', fromSurface: false }, { format: 'png', captureBeyondViewport: true }]) console.log(`LOOK ${name} | cdp ${JSON.stringify(params)} | ${await said(cdp.send('Page.captureScreenshot', params))}`);
    await page.setContent('<body style="background:teal"><h1>Hello</h1>');
    console.log(`LOOK ${name} | with content | ${await said(page.screenshot({ timeout: 60000 }))}`);
    console.log(`LOOK ${name} | whole page | ${await said(page.screenshot({ fullPage: true, timeout: 60000 }))}`);
    const second = await context.newPage();
    console.log(`LOOK ${name} | second page | ${await said(second.screenshot({ timeout: 60000 }))}`);
  } catch (error) { console.log(`LOOK ${name} | ${String(error.message).split('\n')[0].slice(0, 200)}`); }
  finally { await browser?.close().catch(() => {}); }
}
