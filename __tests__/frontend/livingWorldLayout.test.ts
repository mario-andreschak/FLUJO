import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const world = readFileSync(path.join(root, 'src/app/living-watershed.css'), 'utf8');
const chat = readFileSync(path.join(root, 'src/frontend/chat/ChatPage.module.css'), 'utf8');

it('the landscape never changes the page frame and Start scrolls as one page', () => {
  expect(world).not.toMatch(/data-living-scene="home"[^}]*\.app-main[^}]*margin/);
  expect(world).toMatch(/data-living-scene="home"[^}]*\[data-app-frame\][^{]*\{[^}]*background:\s*transparent/);
  expect(world).toMatch(/max-width:\s*767px[^}]*living-watershed__canvas[^}]*display:\s*none/);
  expect(chat).toMatch(/\.page\[data-new\][^{]*\{[^}]*height:\s*auto/);
  expect(chat).toMatch(/\.page\[data-new\][^{]*\.cards[^}]*overflow-y:\s*visible/);
  expect(chat).not.toMatch(/\[data-full\][^{]*\.title|\.chat\[data-full\]::before/);
});
