import assert from 'node:assert/strict';
import test from 'node:test';
import { isFleetView, isFlujo, mayUse, navigationFor, windowFor } from '../src/links.mjs';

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

const view = 'http://m_abcdefghijklmnopqrstuvwx27.localhost:4200/chat?conversation=c1';

test('knows another machine shown through the Fleet view, on any port, and nothing that only looks like it', () => {
  for (const url of [view, 'http://m_abcdefghijklmnopqrstuvwx27.localhost:51234/', 'blob:http://m_abcdefghijklmnopqrstuvwx27.localhost:4200/1']) assert.equal(isFleetView(url), true, url);
  for (const url of [
    'https://m_abcdefghijklmnopqrstuvwx27.localhost:4200/', 'http://m_abcdefghijklmnopqrstuvwx27.localhost/',
    'http://m_abcdefghijklmnopqrstuvwx.localhost:4200/', 'http://m_abcdefghijklmnopqrstuvwx01.localhost:4200/',
    'http://m_abcdefghijklmnopqrstuvwx27.localhost.evil.example:4200/', 'http://evil.example/?m_abcdefghijklmnopqrstuvwx27.localhost:4200',
    'http://x.m_abcdefghijklmnopqrstuvwx27.localhost:4200/', 'nonsense',
  ]) assert.equal(isFleetView(url), false, url);
});

const otherView = 'http://m_zyxwvutsrqponmlkjihgfedc27.localhost:4200/chat';

test('FLUJO\'s own page opens another machine in a window of the app, even when it asked for no opener', () => {
  assert.equal(windowFor({ url: view, disposition: 'new-window', features: 'noopener' }, app, 'http://localhost:4200/fleet'), 'app');
  assert.equal(windowFor({ url: view, disposition: 'foreground-tab' }, app, 'http://localhost:4200/fleet'), 'app');
  assert.equal(windowFor({ url: view, disposition: 'foreground-tab' }, app, view), 'app');
  assert.equal(windowFor({ url: 'https://m_abcdefghijklmnopqrstuvwx27.localhost:4200/', disposition: 'foreground-tab' }, app, 'http://localhost:4200/fleet'), 'browser');
});

test('a machine\'s view cannot open another machine or another local program in a window of the app', () => {
  assert.equal(windowFor({ url: otherView, disposition: 'foreground-tab' }, app, view), 'browser');
  assert.equal(windowFor({ url: 'http://m_abcdefghijklmnopqrstuvwx27.localhost:3000/', disposition: 'foreground-tab' }, app, view), 'browser');
  assert.equal(windowFor({ url: view, disposition: 'foreground-tab' }, app, 'https://example.com/'), 'browser');
});

test('a window showing another machine keeps to that machine\'s view and sends the rest to the browser', () => {
  assert.equal(navigationFor('http://m_abcdefghijklmnopqrstuvwx27.localhost:4200/flows?flow=f1', app, { from: view }), 'stay');
  assert.equal(navigationFor('http://localhost:4200/fleet', app, { from: view }), 'stay');
  assert.equal(navigationFor(otherView, app, { from: view }), 'browser');
  assert.equal(navigationFor('http://m_abcdefghijklmnopqrstuvwx27.localhost:3000/', app, { from: view }), 'browser');
  assert.equal(navigationFor('https://example.com/', app, { from: view }), 'browser');
  assert.equal(navigationFor('file:///etc/passwd', app, { from: view }), 'deny');
  assert.equal(navigationFor(view, app, { from: 'http://localhost:4200/fleet' }), 'browser');
});

test('another machine shown in the app may not use the microphone, notifications or files', () => {
  for (const permission of ['media', 'notifications', 'clipboard-read', 'fileSystem']) assert.equal(mayUse(permission, view, app), false, permission);
});
