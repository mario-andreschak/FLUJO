import assert from 'node:assert/strict';
import test from 'node:test';
import { isFlujo, mayUse, navigationFor, windowFor } from '../src/links.mjs';

const app = 'http://localhost:4200';

test('knows its own pages under every name of this computer, and no other port', () => {
  for (const url of ['http://localhost:4200/chat', 'http://127.0.0.1:4200/', 'http://[::1]:4200/x', 'blob:http://localhost:4200/1-2']) assert.equal(isFlujo(url, app), true, url);
  for (const url of ['http://localhost:4201/', 'https://localhost:4200/', 'http://localhost.evil.example:4200/', 'http://evil.example/?http://localhost:4200', 'file:///etc/passwd', 'nonsense']) assert.equal(isFlujo(url, app), false, url);
  assert.equal(isFlujo('http://localhost:4200', null), false);
});

test('a page that opens a window gets a place for it', () => {
  assert.equal(windowFor({ url: 'http://localhost:4200/flows' }, app), 'app');
  assert.equal(windowFor({ url: 'about:blank', disposition: 'new-window' }, app), 'popup');
  assert.equal(windowFor({ url: 'https://accounts.example/sign-in', disposition: 'new-window', features: 'width=500,height=700' }, app), 'popup');
  assert.equal(windowFor({ url: 'https://docs.example/', disposition: 'foreground-tab' }, app), 'browser');
  assert.equal(windowFor({ url: 'https://docs.example/', disposition: 'new-window', features: 'noopener' }, app), 'browser');
  assert.equal(windowFor({ url: 'mailto:a@example.com' }, app), 'browser');
  for (const url of ['file:///C:/Windows/System32/calc.exe', 'ms-settings:', 'javascript:alert(1)']) assert.equal(windowFor({ url, disposition: 'new-window' }, app), 'deny', url);
});

test('the main window stays with FLUJO; a sign-in window may go from site to site', () => {
  assert.equal(navigationFor('http://127.0.0.1:4200/api/oauth/callback', app), 'stay');
  assert.equal(navigationFor('https://example.com/', app), 'browser');
  assert.equal(navigationFor('https://example.com/', app, { popup: true }), 'stay');
  assert.equal(navigationFor('file:///etc/passwd', app, { popup: true }), 'deny');
  assert.equal(navigationFor('file:///etc/passwd', app), 'deny');
});

test('only FLUJO may use the microphone, notifications and files', () => {
  assert.equal(mayUse('media', 'http://localhost:4200/chat', app), true);
  assert.equal(mayUse('media', 'https://accounts.example/', app), false);
  assert.equal(mayUse('media', undefined, app), false);
  assert.equal(mayUse('geolocation', 'http://localhost:4200/', app), false);
  assert.equal(mayUse('media', 'http://localhost:4200/', null), false);
});
