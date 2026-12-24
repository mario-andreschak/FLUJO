import type { Page } from '@playwright/test';
import { lookAtEveryPicture } from '../../features/pictures.mjs';
import { serveChatPage } from '../chatStandIn';
import { demoChats, type DemoName } from './demoChats';
import { createDemoServer, type DemoServer } from './demoServer';

const shown = new WeakMap<Page, DemoServer>();

/** Opens a made-up chat on the page of the chats. In the page `goOn()` lets its talk go on. */
export async function openTalk(page: Page, baseURL: string, name: string, demo?: DemoServer) {
  const isNew = !shown.has(page);
  const server = demo ?? createDemoServer(name, demoChats[name as DemoName]());
  shown.set(page, server);
  if (isNew) {
    await page.addInitScript(lookAtEveryPicture);
    await page.exposeFunction('goOn', () => { void shown.get(page)!.goOn(); });
  }
  const served = await serveChatPage(server.api);
  page.once('close', () => { void served.close(); });
  await served.use(page);
  await page.goto(`${baseURL}/chat?conversation=${name}`);
}
