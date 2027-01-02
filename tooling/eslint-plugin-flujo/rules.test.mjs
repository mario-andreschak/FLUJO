import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import tsParser from '@typescript-eslint/parser';
import { ESLint, RuleTester } from 'eslint';
import plugin from './index.mjs';
import { COMMON_ASYNC_UTIL_TIMEOUT_MS, COMMON_TEST_TIMEOUT_MS } from './rules/test-waits-without-times.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: {
    parser: tsParser,
    ecmaVersion: 2022,
    sourceType: 'module',
    globals: { setTimeout: 'readonly', setInterval: 'readonly', requestAnimationFrame: 'readonly', requestIdleCallback: 'readonly', window: 'readonly' },
  },
});
const { rules } = plugin;

tester.run('chat-folder-imports', rules['chat-folder-imports'], {
  valid: [
    { code: "import { useChatStore } from '../store';", filename: '/repo/src/frontend/chat/talk/Message.tsx' },
    { code: "import type { ChatPageApi } from '../api';", filename: '/repo/src/frontend/chat/box/send.ts' },
    { code: "import { createChatPageApi } from './client';", filename: '/repo/src/frontend/chat/api/index.ts' },
    { code: "import { createChatPageApi } from '../api';", filename: '/repo/src/frontend/chat/store/index.ts' },
    { code: "export type { ChatPageApi } from '@/frontend/chat/api';", filename: '/repo/src/frontend/chat/talk/types.ts' },
    { code: "import Composer from './box/Composer';", filename: '/repo/src/frontend/chat/ChatPage.tsx' },
    { code: "import Message from './Message';", filename: '/repo/src/frontend/chat/talk/Turn.tsx' },
  ],
  invalid: [
    {
      code: "import Composer from '../box/Composer';",
      filename: '/repo/src/frontend/chat/talk/Turn.tsx',
      errors: [{ messageId: 'siblingFeature' }],
    },
    {
      code: "export { default } from '../box/Composer';",
      filename: '/repo/src/frontend/chat/talk/Composer.ts',
      errors: [{ messageId: 'siblingFeature' }],
    },
    {
      code: "export * from '@/frontend/chat/talk';",
      filename: '/repo/src/frontend/chat/details/index.ts',
      errors: [{ messageId: 'siblingFeature' }],
    },
    {
      code: "const Sheet = lazy(() => import('../setup/Sheet'));",
      filename: '/repo/src/frontend/chat/box/Choosers.tsx',
      errors: [{ messageId: 'siblingFeature' }],
    },
    {
      code: "import Card from '../a-folder-made-later/Card';",
      filename: 'C:\\repo\\src\\frontend\\chat\\talk\\Turn.tsx',
      errors: [{ messageId: 'siblingFeature' }],
    },
    {
      code: "import { createChatPageApi } from '../api';",
      filename: '/repo/src/frontend/chat/details/Panel.tsx',
      errors: [{ messageId: 'apiTypesOnly' }],
    },
    {
      code: "import { createChatStore } from '../store';",
      filename: '/repo/src/frontend/chat/api/client.ts',
      errors: [{ messageId: 'apiOwnsServerOnly' }],
    },
  ],
});

tester.run('date-time-through-helper', rules['date-time-through-helper'], {
  valid: [
    'const label = formatDay(date);',
    'const label = formatDayAndTime(date);',
    'const label = formatNearTime(date);',
  ],
  invalid: [
    { code: "const label = formatDate(date, { dateStyle: 'medium' });", errors: [{ messageId: 'standard' }] },
    { code: 'const label = words.formatDate(date);', errors: [{ messageId: 'standard' }] },
    { code: 'const label = date.toLocaleString();', errors: [{ messageId: 'standard' }] },
    { code: 'const label = date.toLocaleDateString();', errors: [{ messageId: 'standard' }] },
    { code: 'const formatter = new Intl.DateTimeFormat();', errors: [{ messageId: 'standard' }] },
  ],
});

tester.run('hide-react-flow-attribution', rules['hide-react-flow-attribution'], {
  valid: [
    { code: 'const map = <ReactFlow proOptions={{ hideAttribution: true }} />;', filename: 'Map.tsx' },
    { code: 'const other = <Canvas />;', filename: 'Map.tsx' },
  ],
  invalid: [
    { code: 'const map = <ReactFlow />;', filename: 'Map.tsx', errors: [{ messageId: 'hide' }] },
    { code: 'const map = <ReactFlow proOptions={{ hideAttribution: false }} />;', filename: 'Map.tsx', errors: [{ messageId: 'hide' }] },
  ],
});

tester.run('no-workaround-comment', rules['no-workaround-comment'], {
  valid: [
    '// Keep the newest event first so the list reads top-down.',
    '/* hackathon demo data lives in fixtures */',
    'const workaroundCount = 0;',
  ],
  invalid: [
    { code: "// Let's allow overwrite for now.\nwrite();", errors: [{ messageId: 'workaround' }] },
    { code: '/* quick fix: release later, in case it comes back */', errors: [{ messageId: 'workaround' }] },
    { code: '// HACK around the flicker', errors: [{ messageId: 'workaround' }] },
    { code: '// Work-around for the race', errors: [{ messageId: 'workaround' }] },
  ],
});

tester.run('disable-needs-reason', rules['disable-needs-reason'], {
  valid: [
    '// eslint-disable-next-line no-console -- the CLI prints to stdout\nconsole.log(1);',
    '/* eslint-disable no-console -- generated file */',
    '// an eslint-disable mention inside prose is not a directive',
  ],
  invalid: [
    { code: '// eslint-disable-next-line no-console\nconsole.log(1);', errors: [{ messageId: 'noReason' }] },
    // A bare block-level `eslint-disable` also silences this rule; ESLint applies it to every report after it.
    { code: '// eslint-disable-next-line\nconsole.log(1);', errors: [{ messageId: 'noRule' }] },
    { code: 'run(); // eslint-disable-line no-console --   ', errors: [{ messageId: 'noReason' }] },
  ],
});

tester.run('no-double-cast', rules['no-double-cast'], {
  valid: ['const a = value as Widget;', 'const b = value as unknown;', 'const c = <Widget>value;'],
  invalid: [
    { code: 'const a = value as unknown as Widget;', errors: [{ messageId: 'doubleCast' }] },
    { code: 'const b = <Widget><unknown>value;', errors: [{ messageId: 'doubleCast' }] },
  ],
});

tester.run('field-with-label-above', rules['field-with-label-above'], {
  valid: [
    "import { Field } from '@/frontend/components/ui';",
    "import { MenuItem } from '@mui/material';",
  ],
  invalid: [
    { code: "import { Box, TextField } from '@mui/material';", errors: [{ messageId: 'field' }] },
    { code: "import TextField from '@mui/material/TextField';", errors: [{ messageId: 'field' }] },
  ],
});

tester.run('visually-hidden-from-mui', rules['visually-hidden-from-mui'], {
  valid: [
    'const a = { sx: visuallyHidden };',
    "const b = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)' };",
    'const c = { width: 1, height: 1 };',
  ],
  invalid: [
    {
      code: "const a = { position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' };",
      errors: [{ messageId: 'hiddenText' }, { messageId: 'hiddenText' }],
    },
    { code: "const b = { width: 1, clipPath: 'inset(50%)' };", errors: [{ messageId: 'hiddenText' }] },
  ],
});

tester.run('no-unbounded-child-wait', rules['no-unbounded-child-wait'], {
  valid: [
    'const exit = await registration.settle();',
    'await response.close?.();',
    'await thread.close();',
    'void registration.exit.then(() => { exited = true; });',
    "await Promise.race([registration.close.then(() => true), timeout]);",
    "await once(emitter, 'ready');",
    "await once(child, 'close', { signal });",
    "await new Promise(resolve => { const timer = setTimeout(resolve, 5000); child.once('exit', () => { clearTimeout(timer); resolve(); }); });",
    'await Promise.all([first.settle(), second.settle()]);',
  ],
  invalid: [
    { code: 'const exit = await child.exit;', errors: [{ messageId: 'unbounded' }] },
    { code: 'await child.registration.close;', errors: [{ messageId: 'unbounded' }] },
    { code: 'await denialRegistration?.close;', errors: [{ messageId: 'unbounded' }] },
    { code: 'await registration!.exit;', errors: [{ messageId: 'unbounded' }] },
    { code: "await once(child, 'close');", errors: [{ messageId: 'unbounded' }] },
    { code: "await events.once(child, 'exit');", errors: [{ messageId: 'unbounded' }] },
    { code: "await new Promise(resolve => child.once('close', resolve));", errors: [{ messageId: 'unbounded' }] },
    { code: 'await Promise.all([registration.exit, registration.close]);', errors: [{ messageId: 'unbounded' }] },
  ],
});

tester.run('no-node-vm', rules['no-node-vm'], {
  valid: [
    "import { runToolScript } from '@/backend/execution/flow/codeMode/sandbox';",
    "import { Worker } from 'node:worker_threads';",
    'const run = Function.prototype.call;',
  ],
  invalid: [
    { code: "import vm from 'node:vm';", errors: [{ messageId: 'notSandbox' }] },
    { code: "import { runInNewContext } from 'vm';", errors: [{ messageId: 'notSandbox' }] },
    { code: "import { measureMemory } from 'node:vm';", errors: [{ messageId: 'standsStill' }] },
    { code: "await vm.measureMemory({ mode: 'summary' });", errors: [{ messageId: 'standsStill' }] },
    { code: "const vm = require('vm');", errors: [{ messageId: 'notSandbox' }] },
    { code: "const vm = await import('node:vm');", errors: [{ messageId: 'notSandbox' }] },
    { code: 'const run = new Function("return 1");', errors: [{ messageId: 'notSandbox' }] },
  ],
});

tester.run('no-server-actions', rules['no-server-actions'], {
  valid: [
    "'use client'; export const a = 1;",
    'export async function load(value) { return value; }',
    "const label = 'use server';",
  ],
  invalid: [
    { code: "'use server'; export async function load(value) { return value; }", errors: [{ messageId: 'serverAction' }] },
    { code: "export default function Page() { async function save() { 'use server'; } return save; }", errors: [{ messageId: 'serverAction' }] },
  ],
});

tester.run('fleet-target-from-fixed-origin', rules['fleet-target-from-fixed-origin'], {
  valid: [
    "import { urlOn } from '@/backend/services/fleet/targetUrl'; const target = urlOn(origin, `${path}${url.search}`);",
    "const url = new URL(request.url ?? '/', 'http://listener.invalid');",
    "const BASE = 'http://relay.invalid'; const path = new URL(value, BASE).pathname;",
    "const card = new URL('/api/fleet/protocol/card', origin);",
    'const parsed = new URL(address);',
    'await fetch(`${origin}/api/fleet/protocol/card`);',
    'await fetcher(`${RUNPOD_API}/v2/pods/${encodeURIComponent(id)}/logs?tail=${lines}`);',
    'const host = new URL(`http://${value}`).hostname;',
    'http.request(`http://${host}:${port}/x`);',
    'await fetch(`/api/fleet/${id}${suffix}`);',
    "const address = `${origin}/api`; await fetch(`${address}${path}`);",
    'await deps.fetcher(urlOn(address, `${PULL_PATH}?id=${id}`).href);',
    'const label = `${origin}${path}`;',
  ],
  invalid: [
    { code: 'await fetcher(`${origin}${path}`, { method });', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'await deps.fetcher(`${address}${path}`);', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'const url = new URL(origin + path);', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'const target = `${origin}${PULL_PATH}?id=${id}`; await fetch(target);', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'http.request(`http://127.0.0.1:${port}${path}`);', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'await fetch(`${origin}api/fleet`);', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'new Request(`${origin}${path}`);', errors: [{ messageId: 'pastedOntoOrigin' }] },
    { code: 'const target = new URL(`${url.pathname}${url.search}`, origin);', errors: [{ messageId: 'resolvedAgainstOrigin' }] },
    { code: 'const url = new URL(value, origin);', errors: [{ messageId: 'resolvedAgainstOrigin' }] },
    { code: 'const url = new URL(request.url ?? \'/\', `http://${state.host}`);', errors: [{ messageId: 'resolvedAgainstOrigin' }] },
    { code: "let BASE = 'http://relay.invalid'; const url = new URL(value, BASE);", errors: [{ messageId: 'resolvedAgainstOrigin' }] },
    { code: "const url = new URL(path, 'http://127.0.0.1:4200');", errors: [{ messageId: 'resolvedAgainstOrigin' }] },
  ],
});

tester.run('no-endless-file-copy', rules['no-endless-file-copy'], {
  valid: [
    "import { copyChangingFile } from '@/utils/copyChangingFile'; await copyChangingFile(source, target);",
    "import { promises as fs } from 'node:fs'; await fs.rename(source, target);",
    'await editor.copyFile(source);',
  ],
  invalid: [
    { code: "import { promises as fs } from 'node:fs'; await fs.copyFile(source, target);", errors: [{ messageId: 'endlessCopy' }] },
    { code: "import fs from 'fs'; await fs.promises.cp(source, target, { recursive: true });", errors: [{ messageId: 'endlessCopy' }] },
    { code: "import { copyFile } from 'node:fs/promises'; await copyFile(source, target);", errors: [{ messageId: 'endlessCopy' }] },
    { code: "import * as files from 'node:fs'; files.copyFileSync(source, target);", errors: [{ messageId: 'endlessCopy' }] },
  ],
});


tester.run('agent-of-chat-through-helper', rules['agent-of-chat-through-helper'], {
  valid: [
    'const flow = await agentOfChat(chat);',
    'const flow = await flowService.getFlow(id);',
    'const name = chat.flowSnapshot?.name ?? chat.title;',
    'const saved = chat.flowSnapshot && await flowService.getFlow(chat.flowId);',
  ],
  invalid: [
    { code: 'const flow = chat.flowSnapshot ?? await flowService.getFlow(chat.flowId);', errors: [{ messageId: 'ownRule' }] },
    { code: 'const flow = options?.flowSnapshot || (id ? await getFlow(id).catch(() => null) : null);', errors: [{ messageId: 'ownRule' }] },
    { code: 'const models = (flowSnapshot ?? await flowService.getFlow(id))?.allowedModels;', errors: [{ messageId: 'ownRule' }] },
  ],
});

tester.run('conversation-files-through-module', rules['conversation-files-through-module'], {
  valid: [
    { code: "const folder = 'conversation-messages';", filename: '/repo/src/backend/execution/flow/conversationFiles.ts' },
    "import { conversationMessageFiles } from '@/backend/execution/flow/conversationFiles';",
    "const route = '/v1/chat/conversations';",
    { code: 'await loadItem(StorageKey.MODELS, []);', filename: '/repo/src/backend/execution/flow/other.ts' },
    { code: 'await loadItem(key, []);', filename: '/repo/src/backend/services/kvStore/index.ts' },
  ],
  invalid: [
    {
      code: "const folder = path.join(db, 'conversation-messages', conversationId);",
      filename: '/repo/src/backend/execution/flow/other.ts',
      errors: [{ messageId: 'throughModule' }],
    },
    {
      code: 'const folder = `db/conversation-messages/${id}`;',
      filename: '/repo/src/app/api/backup/route.ts',
      errors: [{ messageId: 'throughModule' }],
    },
    {
      code: 'await saveItem(`conversations/${id}`, state);',
      filename: '/repo/src/backend/services/ticket/index.ts',
      errors: [{ messageId: 'throughModule' }],
    },
    {
      code: "import { withConversationSnapshot } from '@/utils/storage/backend';",
      filename: '/repo/src/backend/execution/flow/subflowRecovery.ts',
      errors: [{ messageId: 'throughModule' }],
    },
    {
      code: "import { loadItem as loadItemBackend } from '@/utils/storage/backend'; await loadItemBackend(storageKey, undefined);",
      filename: '/repo/src/backend/execution/flow/runStateLoading.ts',
      errors: [{ messageId: 'throughModule' }],
    },
  ],
});

tester.run('no-literal-output-cap', rules['no-literal-output-cap'], {
  valid: [
    'call({ maxTokens: internalOutputCap(model, 400) });',
    'call({ answerTokens: 400 });',
    'call({ maxTokens: normalizeMaxTokens(model.maxTokens) });',
    'type Input = { maxTokens: 4000 };',
    'const { maxTokens = 400 } = options;',
  ],
  invalid: [
    { code: 'call({ maxTokens: 400 });', errors: [{ messageId: 'literalCap' }] },
    { code: "call({ 'max_tokens': 4096 });", errors: [{ messageId: 'literalCap' }] },
    { code: 'call({ max_completion_tokens: 4096, maxOutputTokens: 8192 });', errors: [{ messageId: 'literalCap' }, { messageId: 'literalCap' }] },
    { code: 'call({ maxTokens: Math.min(4000, window / 32) });', errors: [{ messageId: 'literalCap' }] },
    { code: 'call({ options: { num_predict: 128 } });', errors: [{ messageId: 'literalCap' }] },
  ],
});

tester.run('create-require-through-reflect', rules['create-require-through-reflect'], {
  valid: [
    "import * as nodeModule from 'node:module';\nconst nativeCreateRequire = Reflect.get(nodeModule, 'createRequire');",
    "import { builtinModules } from 'node:module';",
    "import type { createRequire } from 'node:module';",
    "import { createRequire } from './localHelpers';",
    "import { type createRequire } from 'node:module';",
  ],
  invalid: [
    { code: "import { createRequire } from 'node:module';", errors: [{ messageId: 'namedCreateRequire' }] },
    { code: "import { createRequire as makeRequire } from 'module';", errors: [{ messageId: 'namedCreateRequire' }] },
    { code: "import { builtinModules, createRequire } from 'node:module';", errors: [{ messageId: 'namedCreateRequire' }] },
    { code: "import { 'createRequire' as makeRequire } from 'node:module';", errors: [{ messageId: 'namedCreateRequire' }] },
  ],
});

tester.run('no-agy-credential-access', rules['no-agy-credential-access'], {
  valid: [
    "const reasonCode = 'saved-oauth-token-required';",
    "spawn(binary, ['acp', '--gemini-dir', dir, '--agent', 'flujo']);",
    { code: "request('initialize', { clientInfo: { name: 'flujo', title: 'FLUJO' } });", filename: '/repo/src/backend/services/model/adapters/antigravityAcpConnection.ts' },
    { code: "request('initialize', { clientInfo: { name: 'flujo_models' } });", filename: '/repo/src/backend/services/model/adapters/codexDiscovery.ts' },
  ],
  invalid: [
    { code: "const file = path.join(home, '.gemini', 'antigravity-oauth-token');", errors: [{ messageId: 'forbidden' }] },
    { code: "const file = `${dir}/oauth-token`;", errors: [{ messageId: 'forbidden' }] },
    { code: "const file = path.join(home, 'jetski-standalone-oauth-token');", errors: [{ messageId: 'forbidden' }] },
    { code: "const file = `${prefix}-oauth-token`;", errors: [{ messageId: 'forbidden' }] },
    { code: "const file = path.join(dir, 'acp_token.json');", errors: [{ messageId: 'forbidden' }] },
    { code: "await fetch('https://oauth2.googleapis.com/token', { method: 'POST' });", errors: [{ messageId: 'forbidden' }] },
    { code: "const env = { ...process.env, CLOUD_CODE_URL: 'http://127.0.0.1:1' };", errors: [{ messageId: 'forbidden' }] },
    { code: 'if (process.env.CLOUD_CODE_URL) warn();', errors: [{ messageId: 'forbidden' }] },
    { code: "spawn(binary, ['acp', '--use_stubby_auth']);", errors: [{ messageId: 'forbidden' }] },
    { code: "spawn(binary, ['acp', '--is_google_internal', '--is_google3_workspace']);", errors: [{ messageId: 'forbidden' }, { messageId: 'forbidden' }] },
    { code: "await fetch('https://cloudcode-pa.googleapis.com/v1internal:streamGenerateContent');", errors: [{ messageId: 'forbidden' }] },
    { code: "spawn(binary, ['acp', '--override_user_agent_name', 'agy']);", errors: [{ messageId: 'forbidden' }] },
    { code: "const env = { ...process.env, SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' };", errors: [{ messageId: 'forbidden' }] },
    { code: 'if (process.env.AGY_ACP_FORCE_FILE_STORAGE) read();', errors: [{ messageId: 'forbidden' }] },
    { code: "request('initialize', { clientInfo: { name: 'antigravity-ide' } });", filename: '/repo/src/backend/services/model/adapters/antigravityAcpConnection.ts', errors: [{ messageId: 'clientName' }] },
  ],
});

tester.run('no-raw-timers', rules['no-raw-timers'], {
  valid: [
    'useTimeout(() => setOpen(false), 2000);',
    "import { setTimeout } from 'node:timers/promises';\nawait setTimeout(10);",
    'function run(setInterval) { setInterval(); }',
    'scheduler.setTimeout(tick, 5);',
  ],
  invalid: [
    { code: 'setTimeout(() => release(id), 0);', errors: [{ messageId: 'rawTimer', data: { name: 'setTimeout' } }] },
    { code: 'window.requestAnimationFrame(measure);', errors: [{ messageId: 'rawTimer', data: { name: 'window.requestAnimationFrame' } }] },
    { code: 'const id = setInterval(poll, 1000);', errors: [{ messageId: 'rawTimer' }] },
    { code: 'requestIdleCallback(warm);', errors: [{ messageId: 'rawTimer' }] },
  ],
});

tester.run('no-fixed-sleep-in-tests', rules['no-fixed-sleep-in-tests'], {
  valid: [
    'await new Promise(resolve => setTimeout(resolve, 0));',
    'await new Promise(resolve => setTimeout(resolve));',
    'await new Promise(resolve => setImmediate(resolve));',
    'setTimeout(() => controller.abort(), 50);',
    'const timer = setTimeout(onTimeout, 1000);',
    "import { setTimeout as delay } from 'node:timers/promises';\nawait delay(0);",
    'function run(setTimeout) { return new Promise(r => setTimeout(r, 20)); }',
    'await new Promise(resolve => { emitter.once("ready", resolve); setTimeout(() => emitter.emit("tick"), 5); });',
    'await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 10_000))]);',
    "import { setTimeout as delay } from 'node:timers/promises';\nawait Promise.race([exited, delay(5000)]);",
    "import { setInterval } from 'node:timers';\nsetInterval(tick, 20);",
    'await waitUntil(() => calls.length > 0);',
    'for (let turn = 0; turn < 20; turn += 1) await nextTurn();',
    'for (let tries = 0; tries < 5 && !answer; tries += 1) answer = await ask();',
  ],
  invalid: [
    { code: 'await new Promise(resolve => setTimeout(resolve, 20));', errors: [{ messageId: 'fixedSleep' }] },
    { code: 'const flush = () => new Promise(r => setTimeout(r, 20));', errors: [{ messageId: 'fixedSleep' }] },
    { code: 'const sleep = (ms) => new Promise((done) => setTimeout(done, ms));', errors: [{ messageId: 'fixedSleep' }] },
    { code: 'await new Promise(resolve => setTimeout(() => resolve(), 50));', errors: [{ messageId: 'fixedSleep' }] },
    { code: 'await new Promise(function (resolve) { setTimeout(function () { resolve(undefined); }, 50); });', errors: [{ messageId: 'fixedSleep' }] },
    { code: 'await new Promise<void>(resolve => globalThis.setTimeout(resolve, 100));', errors: [{ messageId: 'fixedSleep' }] },
    { code: "import { setTimeout } from 'node:timers/promises';\nawait setTimeout(25);", errors: [{ messageId: 'fixedSleep' }] },
    { code: "import { setTimeout as delay } from 'timers/promises';\nawait delay(ms);", errors: [{ messageId: 'fixedSleep' }] },
    { code: "import * as timers from 'node:timers/promises';\nawait timers.setTimeout(20);", errors: [{ messageId: 'fixedSleep' }] },
    { code: "import timers from 'timers/promises';\nawait timers.setTimeout(20);", errors: [{ messageId: 'fixedSleep' }] },
    { code: "const { setTimeout: wait } = require('node:timers/promises');\nawait wait(20);", errors: [{ messageId: 'fixedSleep' }] },
    { code: "const timers = require('timers/promises');\nawait timers.setTimeout(20);", errors: [{ messageId: 'fixedSleep' }] },
    { code: "import { setTimeout } from 'node:timers';\nawait new Promise(resolve => setTimeout(resolve, 20));", errors: [{ messageId: 'fixedSleep' }] },
    { code: 'await Promise.all([work, new Promise(resolve => setTimeout(resolve, 20))]);', errors: [{ messageId: 'fixedSleep' }] },
    { code: 'for (let i = 0; i < 50 && !done(); i++) await new Promise(resolve => setImmediate(resolve));', errors: [{ messageId: 'countedWait' }] },
    { code: 'for (let i = 0; i < 50 && list().length === 0; i++) await Promise.resolve();', errors: [{ messageId: 'countedWait' }] },
    { code: 'for (let i = 0; !done() && i <= 50; i++) { await tick(); jest.advanceTimersByTime(1); }', errors: [{ messageId: 'countedWait' }] },
  ],
});

describe('no-fixed-sleep-in-tests coverage', () => {
  // A new test folder must not escape the rule (#1627): it covers all of __tests__, not a list of folders.
  it('is on for every test file, in folders that do not exist yet too', async () => {
    const eslint = new ESLint({ cwd: path.resolve(import.meta.dirname, '../..') });
    for (const file of ['__tests__/a-new-folder/new.test.ts', '__tests__/top-level.test.tsx', '__tests__/a-new-folder/fixtures/peer.cjs']) {
      const config = await eslint.calculateConfigForFile(file);
      assert.deepEqual(config.rules['flujo/no-fixed-sleep-in-tests'], [2], file);
      assert.deepEqual(config.rules['flujo/test-waits-without-times'], [2], file);
    }
  });
});

tester.run('test-waits-without-times', rules['test-waits-without-times'], {
  valid: [
    'await waitUntil(() => done(), { waitingFor: "the run to finish" });',
    'await waitUntil(() => done());',
    'jest.setTimeout(180_000);',
    'jest.setTimeout(5 * 60_000);',
    'if (outFile) jest.setTimeout(900_000);',
    'const LONG_MS = 240_000; it("walks through all steps", async () => {}, LONG_MS);',
    'beforeAll(async () => {}, 180_000);',
    'it.each([1, 2])("handles %d", async () => {}, 240_000);',
    'const runs = Number(process.env.RUNS ?? 60); it("scales", async () => {}, runs * 5_000);',
    'await execute("subflow_wait", { timeoutMs: 0 });',
    'await run(task, { timeoutMs: Infinity });',
    'await assign({ timeoutMs: undefined });',
    'const mockModule = { timeoutMs: () => 2_000 };',
    'expect(fleetJson).toHaveBeenCalledWith("m1", "/v1/models", expect.objectContaining({ timeoutMs: 30_000 }));',
    'expect(client._versionNegotiation).toEqual({ mode: "auto", probe: { timeoutMs: 20_000 } });',
    'await withWorkspaceRecoveryCapture(task, { timeoutMs: command.timeoutMs });',
    "import { LONGEST_CALL_MS } from '@/backend/services/fleet/patientFetch';\nawait sendThroughInbox(peer, call, { timeoutMs: LONGEST_CALL_MS });",
    "import { configure, screen, waitFor, within } from '@testing-library/react';\nconfigure({ defaultHidden: true });\nconfigure({ defaultHidden: true, asyncUtilTimeout: 60_000 });\nawait waitFor(() => expect(done()).toBe(true));\nawait waitFor(() => expect(done()).toBe(true), { interval: 300 });\nawait screen.findByRole('button', { name: 'Save' });\nawait within(sheet).findByText('Ready', { exact: false });",
    'const answer = (body, status) => [body, status]; answer({}, 200);',
    'function reduce(list) { return list.reduce((sum, item) => sum + item, 0); }',
  ],
  invalid: [
    { code: 'await waitUntil(() => done(), { timeoutMs: 15_000, waitingFor: "done" });', errors: [{ messageId: 'waitWithTime' }] },
    { code: "import { waitUntil as poll } from '../helpers/waitFor';\nawait poll(() => done(), { timeoutMs: 5_000 });", errors: [{ messageId: 'waitWithTime' }] },
    { code: 'const STUCK_MS = 45_000;\nawait waitUntil(() => done(), { waitingFor: "done", timeoutMs: STUCK_MS });', errors: [{ messageId: 'waitWithTime' }] },
    { code: 'const until = (fn, waitingFor, timeoutMs) => waitUntil(fn, { waitingFor, timeoutMs });', errors: [{ messageId: 'waitWithTime' }] },
    { code: 'async function waitFor(fn, timeoutMs = 30_000) { return fn(timeoutMs); }', errors: [{ messageId: 'waitWithTime' }] },
    { code: 'await dispatcher.submit(input, { waitForCompletion: true, timeoutMs: 2_000 });', errors: [{ messageId: 'waitWithTime' }] },
    { code: 'await fleetJson(id, "/v1/models", { timeoutMs: 3_000 });', errors: [{ messageId: 'waitWithTime' }] },
    { code: 'await expect(waitUntil(() => done(), { timeoutMs: 1_500 })).rejects.toThrow();', errors: [{ messageId: 'waitWithTime' }] },
    { code: "import { waitFor } from '@testing-library/react';\nawait waitFor(() => expect(done()).toBe(true), { timeout: 3_000 });", errors: [{ messageId: 'waitWithTime' }] },
    { code: "import { waitFor } from '@testing-library/dom';\nconst SOON = { timeout: 5_000 };\nawait waitFor(() => expect(done()).toBe(true), SOON);", errors: [{ messageId: 'waitWithTime' }] },
    { code: "import { screen } from '@testing-library/react';\nawait screen.findByText('Ready', undefined, { timeout: 2_000 });", errors: [{ messageId: 'waitWithTime' }] },
    { code: "import { within } from '@testing-library/react';\nawait within(sheet).findByRole('button', { name: 'Save' }, { timeout: 5_000 });", errors: [{ messageId: 'waitWithTime' }] },
    { code: "import { configure } from '@testing-library/react';\nconfigure({ asyncUtilTimeout: 5_000 });", errors: [{ messageId: 'shortPageLimit' }] },
    { code: "import { configure } from '@testing-library/dom';\nconfigure({ defaultHidden: true, asyncUtilTimeout: 30_000 });", errors: [{ messageId: 'shortPageLimit' }] },
    { code: 'jest.setTimeout(60_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'jest.setTimeout(120_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'jest.setTimeout(outFile ? 900_000 : 120_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'it("is quick", async () => {}, 20_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'test.skip("is quick", async () => {}, 120_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'it.each([1, 2])("row %d", async () => {}, 45_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: '(isWin ? it.skip : it).each([1, 2])("row %d", async () => {}, 45_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'beforeAll(async () => {}, 60_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'afterEach(async () => {}, 10_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'const CASE_MS = process.platform === "win32" ? 90_000 : 30_000;\nit("runs", async () => {}, CASE_MS);', errors: [{ messageId: 'shortLimit' }] },
    { code: '(isWin ? it.skip : it)("runs", async () => {}, 20_000);', errors: [{ messageId: 'shortLimit' }] },
    { code: 'const liveIt = hasKey ? it : it.skip;\nliveIt("runs", async () => {}, 60_000);', errors: [{ messageId: 'shortLimit' }] },
  ],
});

describe('test-waits-without-times common limit', () => {
  it('matches the common limits in jest.setup.ts', () => {
    const setup = readFileSync(path.resolve(import.meta.dirname, '../../jest.setup.ts'), 'utf8');
    const match = /\bjest\.setTimeout\(([0-9_]+)\)/.exec(setup);
    assert.ok(match, 'jest.setup.ts must call jest.setTimeout(<number>)');
    assert.equal(Number(match[1].replaceAll('_', '')), COMMON_TEST_TIMEOUT_MS);
    const pageMatch = /\basyncUtilTimeout:\s*([0-9_]+)/.exec(setup);
    assert.ok(pageMatch, 'jest.setup.ts must configure asyncUtilTimeout');
    assert.equal(Number(pageMatch[1].replaceAll('_', '')), COMMON_ASYNC_UTIL_TIMEOUT_MS);
  });
});

tester.run('remove-test-folders-patiently', rules['remove-test-folders-patiently'], {
  valid: [
    'await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });',
    'await fs.rm(file, { force: true });',
    'fs.mkdirSync(dir, { recursive: true });',
    'await fs.rm(dir, options);',
  ],
  invalid: [
    ['await fs.rm(dir, { recursive: true, force: true });', 'await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });'],
    ['rmSync(dir, { force: true, recursive: true });', 'rmSync(dir, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 });'],
    ['fs.promises.rm(dir, { recursive: true }).catch(() => undefined);', 'fs.promises.rm(dir, { recursive: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);'],
  ].map(([code, output]) => ({ code, output, errors: [{ messageId: 'onlyOnce' }] })),
});

tester.run('page-tests-share-environment', rules['page-tests-share-environment'], {
  valid: [
    '/** @jest-environment ./jest.environment.jsdom.cjs */\nrender();',
    '/** @jest-environment node */\nrun();',
    'const text = "@jest-environment jsdom";',
    'render();',
  ],
  invalid: [
    {
      code: '/** @jest-environment jsdom */\nrender();',
      output: '/** @jest-environment ./jest.environment.jsdom.cjs */\nrender();',
      errors: [{ messageId: 'plainEnvironment' }],
    },
    {
      code: '/**\n * What it checks.\n * @jest-environment jsdom\n */\nrender();',
      output: '/**\n * What it checks.\n * @jest-environment ./jest.environment.jsdom.cjs\n */\nrender();',
      errors: [{ messageId: 'plainEnvironment' }],
    },
  ],
});

tester.run('lazy-load-needs-boundary', rules['lazy-load-needs-boundary'], {
  valid: [
    "import { lazyOptional } from '@/frontend/lazy';\nconst RiverWorld = lazyOptional(() => import('./RiverWorld'), { name: 'RiverWorld' });",
    "import { lazyEssential } from '@/frontend/lazy';\nconst Navigation = lazyEssential(() => import('./Navigation'), { name: 'Navigation', loading: () => null });",
    "import { use, Suspense } from 'react';\nconst value = use(promise);",
    "import { lazy } from './lazyHelpers';\nlazy(load);",
    'cache.lazy(load);',
  ],
  invalid: [
    {
      code: "import dynamic from 'next/dynamic';\nconst RiverWorld = dynamic(() => import('./RiverWorld'), { ssr: false, loading: () => null });",
      errors: [{ messageId: 'bareLazyLoad', data: { name: 'next/dynamic' } }],
    },
    { code: "import dynamicImport from 'next/dynamic';", errors: [{ messageId: 'bareLazyLoad', data: { name: 'next/dynamic' } }] },
    { code: "import { lazy } from 'react';\nconst Dock = lazy(() => import('./Dock'));", errors: [{ messageId: 'bareLazyLoad', data: { name: 'React.lazy' } }] },
    { code: "import { lazy as later } from 'react';\nlater(() => import('./Dock'));", errors: [{ messageId: 'bareLazyLoad', data: { name: 'React.lazy' } }] },
    { code: "import React from 'react';\nconst Dock = React.lazy(() => import('./Dock'));", errors: [{ messageId: 'bareLazyLoad', data: { name: 'React.lazy' } }] },
    { code: "import * as R from 'react';\nR.lazy(() => import('./Dock'));", errors: [{ messageId: 'bareLazyLoad', data: { name: 'React.lazy' } }] },
    { code: "const dynamic = require('next/dynamic');", errors: [{ messageId: 'bareLazyLoad', data: { name: 'next/dynamic' } }] },
    { code: "const { default: dynamic } = await import('next/dynamic');", errors: [{ messageId: 'bareLazyLoad', data: { name: 'next/dynamic' } }] },
  ],
});

tester.run('no-sync-fs', rules['no-sync-fs'], {
  valid: [
    "import fs from 'node:fs/promises';\nawait fs.readFile(p);",
    "import { createReadStream } from 'fs';\ncreateReadStream(p);",
    "import fs from 'fs';\nawait fs.promises.readFile(p);",
    'cache.readSync(key);',
  ],
  invalid: [
    { code: "import fs from 'fs';\nfs.readFileSync(p);", errors: [{ messageId: 'syncFs', data: { name: 'readFileSync' } }] },
    { code: "import * as fs from 'node:fs';\nfs.existsSync(p);", errors: [{ messageId: 'syncFs' }] },
    { code: "import { writeFileSync as write } from 'node:fs';\nwrite(p, d);", errors: [{ messageId: 'syncFs', data: { name: 'writeFileSync' } }] },
    { code: "const { statSync } = require('fs');\nstatSync(p);", errors: [{ messageId: 'syncFs' }] },
    { code: "require('fs').mkdirSync(p);", errors: [{ messageId: 'syncFs' }] },
    { code: "import fs from 'node:fs';\nfs.realpathSync(p);", errors: [{ messageId: 'syncRealpath' }] },
    { code: "import { realpathSync } from 'fs';\nrealpathSync(p);", errors: [{ messageId: 'syncRealpath' }] },
  ],
});

tester.run('no-sync-child-process', rules['no-sync-child-process'], {
  valid: [
    "import { spawn } from 'node:child_process';\nspawn(command, args);",
    "import childProcess from 'child_process';\nchildProcess.exec(command, callback);",
    'runner.execSync(command);',
  ],
  invalid: [
    { code: "import { execSync } from 'child_process';\nexecSync(command);", errors: [{ messageId: 'syncChildProcess', data: { name: 'execSync' } }] },
    { code: "import { spawnSync as run } from 'node:child_process';\nrun(command);", errors: [{ messageId: 'syncChildProcess', data: { name: 'spawnSync' } }] },
    { code: "import * as childProcess from 'child_process';\nchildProcess.execFileSync(file);", errors: [{ messageId: 'syncChildProcess', data: { name: 'execFileSync' } }] },
    { code: "const { execSync: run } = require('node:child_process');\nrun(command);", errors: [{ messageId: 'syncChildProcess', data: { name: 'execSync' } }] },
    { code: "const { spawnSync } = await import('node:child_process');\nspawnSync(command);", errors: [{ messageId: 'syncChildProcess', data: { name: 'spawnSync' } }] },
    { code: "import * as childProcess from 'child_process';\nrunWith(childProcess.execSync);", errors: [{ messageId: 'syncChildProcess', data: { name: 'execSync' } }] },
    { code: "require('child_process').spawnSync(command);", errors: [{ messageId: 'syncChildProcess', data: { name: 'spawnSync' } }] },
  ],
});

tester.run('no-adhoc-startup-error-match', rules['no-adhoc-startup-error-match'], {
  valid: [
    'const hint = findStartupFailureHint(result.error);',
    "if (error.code === 'MODULE_NOT_FOUND') return fallback();",
    "if ('ERR_MODULE_NOT_FOUND' !== err.code) throw err;",
    "const label = 'Module not installed';",
  ],
  invalid: [
    {
      code: "if (consoleOutput.includes(\"MODULE_NOT_FOUND\")) {\n  setMessage({ type: 'error', text: t('mcp.local.run.moduleNotFound') });\n}",
      errors: [{ messageId: 'adhocMatch', data: { marker: 'MODULE_NOT_FOUND' } }],
    },
    { code: 'const missing = /ModuleNotFoundError: (.+)/.exec(stderr);', errors: [{ messageId: 'adhocMatch', data: { marker: 'ModuleNotFoundError' } }] },
    { code: "if (text.startsWith(`Error: Cannot find module ${name}`)) warn();", errors: [{ messageId: 'adhocMatch' }] },
    { code: "const isMissing = stderr.includes(\"can't open file\");", errors: [{ messageId: 'adhocMatch' }] },
    { code: "const isMissing = codes.includes('MODULE_NOT_FOUND');", errors: [{ messageId: 'adhocMatch' }] },
  ],
});

tester.run('copy-through-helper', rules['copy-through-helper'], {
  valid: [
    "import { copyText } from '@/frontend/utils/copyText'; if (await copyText(link)) setCopied(true);",
    "const { files } = filesOf(event.clipboardData);",
    "stream.write(text);",
    "document.execCommand('insertText', false, text);",
  ],
  invalid: [
    { code: "await navigator.clipboard.writeText(link); setCopied(true);", errors: [{ messageId: 'direct' }] },
    { code: "navigator.clipboard?.writeText?.(link);", errors: [{ messageId: 'direct' }] },
    { code: "window.navigator.clipboard.write([item]);", errors: [{ messageId: 'direct' }] },
    { code: "document.execCommand('copy');", errors: [{ messageId: 'direct' }] },
  ],
});

tester.run('realpath-through-helper', rules['realpath-through-helper'], {
  valid: [
    "import { realpath } from '@/utils/realpath'; if (await realpath(folder) !== folder) refuse();",
    "import { canonicalRealpath } from '@/utils/realpath'; const same = await canonicalRealpath(a) === await canonicalRealpath(b);",
    "import { promises as fs } from 'node:fs'; await fs.lstat(folder);",
    "sftp.realpath('.', done);",
  ],
  invalid: [
    {
      code: "import { promises as fs } from 'node:fs'; if (path.relative(directory, await fs.realpath(directory)) !== '') refuse();",
      errors: [{ messageId: 'direct' }],
    },
    { code: "import fs from 'node:fs/promises'; await fs.realpath(target);", errors: [{ messageId: 'direct' }] },
    { code: "import fs from 'fs'; const parent = await fs.promises.realpath(folder);", errors: [{ messageId: 'direct' }] },
    { code: "import * as fs from 'node:fs'; fs.realpath(target, done);", errors: [{ messageId: 'direct' }] },
    { code: "import { realpath } from 'node:fs/promises';", errors: [{ messageId: 'direct' }] },
    { code: "import fs from 'fs'; const { realpath } = fs.promises;", errors: [{ messageId: 'direct' }] },
    { code: "const { promises: files } = require('node:fs'); files.realpath(target);", errors: [{ messageId: 'direct' }] },
    { code: "const resolved = (await import('node:fs/promises')).realpath(target);", errors: [{ messageId: 'direct' }] },
  ],
});

tester.run('new-folder-through-helper', rules['new-folder-through-helper'], {
  valid: ["import { newFolder } from '@/utils/newFolder'; const folder = await newFolder(prefix);", "import { promises as fs } from 'node:fs'; await fs.mkdir(folder);"],
  invalid: [
    { code: "import { promises as fs } from 'node:fs'; const folder = await fs.mkdtemp(prefix);", errors: [{ messageId: 'direct' }] },
    { code: "import fs from 'node:fs'; await fs.promises.mkdtemp(prefix);", errors: [{ messageId: 'direct' }] },
    { code: "import { mkdtemp as make } from 'node:fs/promises';", errors: [{ messageId: 'direct' }] },
    { code: "const { mkdtemp } = await import('node:fs/promises');", errors: [{ messageId: 'direct' }] },
  ],
});

tester.run('free-memory-through-helper', rules['free-memory-through-helper'], {
  valid: [
    "import { freeMemoryBytes } from '@/utils/freeMemory'; const room = freeMemoryBytes();",
    "import os from 'node:os'; const all = os.totalmem();",
  ],
  invalid: [
    { code: "import os from 'node:os'; const room = os.freemem();", errors: [{ messageId: 'direct' }] },
    { code: "import { freemem } from 'node:os';", errors: [{ messageId: 'direct' }] },
    { code: 'const room = process.availableMemory();', errors: [{ messageId: 'direct' }] },
    { code: 'const { availableMemory } = process;', errors: [{ messageId: 'direct' }] },
  ],
});

tester.run('no-hand-rolled-file-retry', rules['no-hand-rolled-file-retry'], {
  valid: [
    "await retryTransientFileOperation(() => fs.readFile(file, 'utf8'), { label: 'storage-read' });",
    "await replaceFileWithRetry(temporary, target, { label: 'workspace-metadata-replace' });",
    'await fs.rm(file, { force: true, maxRetries: 5 });',
    // Telling the user a folder is not readable is not a retry.
    "try { await fs.readdir(dir); } catch (error) { if (error.code === 'EACCES' || error.code === 'EPERM') return forbidden(); }",
    // A live process the caller may not signal is still alive.
    "function alive(pid) { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } }",
    // Renaming a directory onto an existing one fails with EPERM on Windows: a collision, not a lock.
    "while (true) { try { await fs.rename(candidate, lock); return; } catch (error) { if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error; } await wait(); }",
    // A loop over directory entries that skips unreadable ones.
    "for (const name of names) { try { await read(name); } catch (error) { if (error.code === 'EACCES') continue; throw error; } }",
    // A function defined inside a loop is not part of that loop's retry.
    "for (let i = 0; i < 3; i++) { handlers.push(() => { try { stop(); } catch (error) { return error.code === 'EPERM'; } }); }",
  ],
  invalid: [
    { code: "const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY']);", errors: [{ messageId: 'retryCode', data: { code: 'EBUSY' } }] },
    { code: "if (code === `EMFILE`) await sleep(10);", errors: [{ messageId: 'retryCode', data: { code: 'EMFILE' } }] },
    { code: 'await fs.rm(folder, { recursive: true, force: true, maxRetries: 5 });', errors: [{ messageId: 'nestedRetry' }] },
    { code: "type Busy = 'EAGAIN';", errors: [{ messageId: 'retryCode', data: { code: 'EAGAIN' } }] },
    {
      code: "for (let attempt = 0; ; attempt++) { try { await fs.rename(a, b); break; } catch (error) { if (attempt >= 14 || !['EPERM', 'EACCES'].includes(error.code)) throw error; await sleep(5); } }",
      errors: [{ messageId: 'retryLoop' }],
    },
    {
      code: "while (true) { try { return await fs.unlink(file); } catch (error) { if (error.code !== 'EPERM') throw error; await delay(25); } }",
      errors: [{ messageId: 'retryLoop' }],
    },
    {
      code: "do { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (!isTransientFileError(error)) throw error; } await sleep(50); } while (tries++ < 3);",
      errors: [{ messageId: 'retryLoop' }],
    },
    {
      code: "for (let attempt = 0; attempt < 5; attempt++) { try { await fs.rm(dir, { recursive: true }); return; } catch (error) { if (error.code === 'EBUSY' || error.code === 'EPERM') continue; throw error; } }",
      errors: [{ messageId: 'retryLoop' }, { messageId: 'retryCode', data: { code: 'EBUSY' } }],
    },
  ],
});

tester.run('single-tool-approval-gate', rules['single-tool-approval-gate'], {
  valid: [
    'const level = approvalLevelOf(state);',
    'setRequireApproval(conversation.requireApproval ?? false);',
    'if (requireApproval || held.length > 0) hold();',
    "import { listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';",
    {
      code: "import { registerPendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';",
      filename: '/repo/src/backend/execution/flow/toolApprovalGate.ts',
    },
    {
      code: "import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';",
      filename: '/repo/src/app/api/approvals/[id]/route.ts',
    },
    {
      code: "import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';",
      filename: '/repo/src/backend/services/pendingInputs/answerPendingInput.ts',
    },
    { code: "sharedState.status = 'awaiting_tool_approval';", filename: '/repo/src/backend/execution/flow/runFlow.ts' },
    { code: "state.status = 'awaiting_tool_approval';", filename: '/repo/src/backend/execution/flow/pendingInputs.ts' },
  ],
  invalid: [
    { code: 'run({ requireApproval: state.requireApproval ?? true });', errors: [{ messageId: 'fallback', data: { name: 'requireApproval' } }] },
    { code: 'const gate = input.requireToolApproval ?? defaults.gate;', errors: [{ messageId: 'fallback', data: { name: 'requireToolApproval' } }] },
    { code: 'const gate = requireApproval || true;', errors: [{ messageId: 'fallback' }] },
    {
      code: "import { resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';",
      filename: '/repo/src/app/api/approvals/[id]/route.ts',
      errors: [{ messageId: 'decisionPoint', data: { name: 'resolvePendingApproval' } }],
    },
    {
      code: "import { registerPendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';",
      filename: '/repo/src/backend/services/model/adapters/newAdapter.ts',
      errors: [{ messageId: 'decisionPoint', data: { name: 'registerPendingApproval' } }],
    },
    {
      code: "import { resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';",
      filename: '/repo/src/app/api/approvals/route.ts',
      errors: [{ messageId: 'decisionPoint', data: { name: 'resolvePendingApproval' } }],
    },
    {
      code: "import { applyApprovalDecision } from '../flow/resumeAfterApproval';",
      filename: '/repo/src/backend/services/scheduler/autoApprove.ts',
      errors: [{ messageId: 'decisionPoint', data: { name: 'applyApprovalDecision' } }],
    },
    {
      code: "state.status = 'awaiting_tool_approval';",
      filename: '/repo/src/backend/execution/flow/nodes/NewNode.ts',
      errors: [{ messageId: 'pauseWriter' }],
    },
    {
      code: "import * as approvals from '@/backend/execution/flow/toolApprovalRegistry';",
      filename: '/repo/src/backend/services/newService.ts',
      errors: [{ messageId: 'decisionPoint' }],
    },
    {
      code: "const { applyApprovalDecision } = await import('@/backend/execution/flow/resumeAfterApproval');",
      filename: '/repo/src/backend/services/newService.ts',
      errors: [{ messageId: 'decisionPoint' }],
    },
  ],
});

tester.run('mcp-feature-defaults', rules['mcp-feature-defaults'], {
  valid: [
    'const on = mcpAppsEnabled(config);',
    'if (config.enableMcpApps === false) off();',
    'const changed = detail.config?.enableMcpApps !== false;',
    'if (config.enableMcpApps || config.elicitation?.enabled) refuse();',
    {
      code: 'export const on = (config) => config.enableMcpApps === true;',
      filename: '/repo/src/shared/utils/mcpClientFeatures.ts',
    },
  ],
  invalid: [
    { code: 'const on = config.enableMcpApps === true;', errors: [{ messageId: 'compare', data: { name: 'enableMcpApps' } }] },
    { code: 'if (config.enableMcpSkills !== true) return;', errors: [{ messageId: 'compare', data: { name: 'enableMcpSkills' } }] },
    { code: 'const on = true === server?.enableMcpApps;', errors: [{ messageId: 'compare' }] },
    { code: 'const on = config.elicitation?.enabled === true;', errors: [{ messageId: 'compare', data: { name: 'elicitation.enabled' } }] },
    { code: 'const saved = { enableMcpApps: descriptor.enableMcpApps ?? false };', errors: [{ messageId: 'fallback', data: { name: 'enableMcpApps' } }] },
    { code: 'const on = config?.elicitation?.enabled ?? true;', errors: [{ messageId: 'fallback', data: { name: 'elicitation.enabled' } }] },
    { code: 'function Card({ name, enableMcpSkills = false }) { return name; }', errors: [{ messageId: 'fallback', data: { name: 'enableMcpSkills' } }] },
  ],
});

tester.run('json-body-through-helper', rules['json-body-through-helper'], {
  valid: [
    'export async function POST(request: Request) { const body = await readJsonBody(request); return body; }',
    'export async function POST(request: Request) { return readJsonBodyOr(request, null); }',
    'async function load() { const response = await fetch("/x"); return response.json(); }',
    'export async function GET() { return Response.json({ ok: true }); }',
    'export async function POST(request: Request) { try { const body = await readJsonBody(request); if (!body.ok) return body.response; } catch (error) { return fail(error); } }',
  ],
  invalid: [
    { code: 'export async function POST(request: Request) { return await request.json(); }', errors: [{ messageId: 'rawJson' }] },
    { code: 'export async function PUT(req: Request) { return req.json().catch(() => null); }', errors: [{ messageId: 'rawJson' }] },
    { code: 'export async function PATCH(incoming: Request) { return incoming.json(); }', errors: [{ messageId: 'rawJson' }] },
    { code: 'export const DELETE = async (event: Request) => event.json();', errors: [{ messageId: 'rawJson' }] },
    { code: 'async function parse(request: Request) { return request.json(); }', errors: [{ messageId: 'rawJson' }] },
    { code: 'export async function POST(request: Request) { try { const body = await readJsonBody(request); if (!body.ok) return body.response; } catch { /* empty body is fine */ } }', errors: [{ messageId: 'lenientCatch' }] },
  ],
});

tester.run('content-disposition-through-helper', rules['content-disposition-through-helper'], {
  valid: [
    "const headers = { 'Content-Disposition': contentDisposition('inline', name) };",
    "headers.set('Content-Disposition', contentDisposition('attachment', 'a.zip'));",
    "const headers = { 'Content-Type': 'application/zip' };",
    "const value = response.headers.get('Content-Disposition');",
  ],
  invalid: [
    { code: "const headers = { 'Content-Disposition': `inline; filename=\"${name}\"` };", errors: [{ messageId: 'rawDisposition' }] },
    { code: "const headers = { 'content-disposition': 'attachment; filename=a.zip' };", errors: [{ messageId: 'rawDisposition' }] },
    { code: "headers.set('Content-Disposition', `attachment; filename=\"${name}\"`);", errors: [{ messageId: 'rawDisposition' }] },
  ],
});

tester.run('owner-only-mode-through-helper', rules['owner-only-mode-through-helper'], {
  valid: [
    'if (grantsOthers(stat)) throw new Error();',
    'if (grantsOthers(stat, 0o022)) throw new Error();',
    'const executable = (stat.mode & 0o111) !== 0;',
    'const kind = (stat.mode & 0o170000) === 0o040000;',
    'const owner = (stat.mode & BigInt(0o700)) !== BigInt(0o700);',
    'const sticky = (stat.mode & BigInt(0o1000)) === BigInt(0);',
    'archive.file(name, data, { unixPermissions: Number(stat.mode & BigInt(0o100777)) });',
  ],
  invalid: [
    { code: 'if ((stat.mode & 0o077) !== 0) throw new Error();', errors: [{ messageId: 'rawModeCheck' }] },
    { code: 'if ((opened.mode & BigInt(0o077)) !== BigInt(0)) throw new Error();', errors: [{ messageId: 'rawModeCheck' }] },
    { code: 'const open = (stat.mode & BigInt(0o022)) !== BigInt(0);', errors: [{ messageId: 'rawModeCheck' }] },
    { code: 'const exact = (stat.mode & 0o777) === 0o700;', errors: [{ messageId: 'rawModeCheck' }] },
    { code: 'const ok = (0o077 & stat.mode) === 0;', errors: [{ messageId: 'rawModeCheck' }] },
  ],
});

tester.run('route-origin-through-helper', rules['route-origin-through-helper'], {
  valid: [
    'const card = await buildCard(requestOrigin(request));',
    'const query = new URL(request.url).searchParams;',
    'const allowed = new URL(settings.address).origin;',
    "const host = request.headers.get('host') ?? request.nextUrl.host;",
  ],
  invalid: [
    { code: 'const card = await buildCard(new URL(request.url).origin);', errors: [{ messageId: 'listenerAddress' }] },
    { code: "const back = new URL('/callback', new URL(req.url).origin);", errors: [{ messageId: 'listenerAddress' }] },
    { code: 'const card = await buildCard(request.nextUrl.origin);', errors: [{ messageId: 'listenerAddress' }] },
    { code: "const url = new URL('/packages', request.url);", errors: [{ messageId: 'listenerAddress' }] },
    { code: "const url = new URL('/packages', request.nextUrl);", errors: [{ messageId: 'listenerAddress' }] },
  ],
});

tester.run('websites-through-door', rules['websites-through-door'], {
  valid: [
    "const headers = { 'Cache-Control': 'no-store' };",
    "const asked = request.headers.get('access-control-request-method');",
  ],
  invalid: [
    { code: "const corsHeaders = { 'Access-Control-Allow-Origin': '*' };", errors: [{ messageId: 'ownHeader' }] },
    { code: "response.headers.set('access-control-allow-origin', origin);", errors: [{ messageId: 'ownHeader' }] },
    { code: 'response.headers.set(`Access-Control-Allow-Origin`, origin);', errors: [{ messageId: 'ownHeader' }] },
  ],
});

tester.run('route-request-required', rules['route-request-required'], {
  valid: [
    'export async function GET(request: Request) { return request; }',
    'export async function GET() { return null; }',
    'export const POST = async (request: Request) => request;',
    'async function helper(request?: Request) { return request; }',
    'export function format(value?: string) { return value; }',
    [
      'export function GET(): Response;',
      'export function GET(request: Request): Response;',
      "export function GET(request: Request = new Request('http://x/')) { return new Response(request.url); }",
    ].join('\n'),
  ],
  invalid: [
    { code: 'export async function GET(request?: Request) { return request; }', errors: [{ messageId: 'optionalRequest', data: { name: 'GET' } }] },
    { code: 'export async function PATCH(request: Request = new Request("http://x")) { return request; }', errors: [{ messageId: 'optionalRequest' }] },
    { code: 'export const DELETE = async (request?: Request) => request;', errors: [{ messageId: 'optionalRequest', data: { name: 'DELETE' } }] },
    {
      code: [
        'export function GET(request: Request): Response;',
        'export function GET(request?: Request): Response;',
        'export function GET(request?: Request) { return new Response(String(request)); }',
      ].join('\n'),
      errors: [{ messageId: 'optionalRequest' }],
    },
  ],
});

// A test skipped on Linux, where the full run checks test-baseline.json, needs its entry there (#1590).
const skipBaselineDir = mkdtempSync(path.join(os.tmpdir(), 'flujo-skip-baseline-'));
after(() => rmSync(skipBaselineDir, { recursive: true, force: true }));
const skipBaselineFile = path.join(skipBaselineDir, 'test-baseline.json');
writeFileSync(skipBaselineFile, JSON.stringify({
  stages: {
    ci: {
      intentionalSkips: [
        { suite: '__tests__/mcp/shares.test.ts', name: 'shared folders opens a share', reason: 'Windows shares only exist on Windows.', platforms: ['linux', 'darwin'] },
        { suite: '__tests__/mcp/shares.test.ts', name: 'no reason given', reason: ' ' },
      ],
    },
    isolated: { intentionalSkips: [{ suite: '__tests__/mcp/shares.test.ts', name: 'listed in the wrong stage', reason: 'Windows only.' }] },
  },
}));
const skipCase = (code, extra = {}) => ({
  code, filename: path.join(process.cwd(), '__tests__', 'mcp', 'shares.test.ts'), options: [{ baselineFile: skipBaselineFile }], ...extra,
});

tester.run('platform-skip-needs-baseline', rules['platform-skip-needs-baseline'], {
  valid: [
    skipCase("const onWindows = process.platform === 'win32' ? it : it.skip;\ndescribe('shared folders', () => { onWindows('opens a share', () => {}); });"),
    skipCase("describe('shared folders', () => { (process.platform === 'win32' ? it : it.skip)('opens a share', () => {}); });"),
    skipCase("const posix = process.platform === 'win32' ? it.skip : it;\nposix('reads a fifo', () => {});"),
    skipCase("const live = process.env.LIVE === '1' ? it : it.skip;\nlive('talks to the provider', () => {});"),
    skipCase("it('runs everywhere', () => {});\nit.skip('skipped everywhere is the baseline check\\'s own business', () => {});"),
    skipCase("const isWindows = process.platform === 'win32';\nconst onWindows = isWindows ? describe : describe.skip;\nonWindows('shared folders', () => { it('opens a share', () => {}); });"),
  ],
  invalid: [
    skipCase("const onWindows = process.platform === 'win32' ? it : it.skip;\nonWindows('opens a share', () => {});", {
      errors: [{ messageId: 'missing', data: { platforms: 'linux', suite: '__tests__/mcp/shares.test.ts', name: 'opens a share', stage: 'ci', platformList: '"linux", "darwin"' } }],
    }),
    skipCase("const onWindows = process.platform === 'win32' ? describe : describe.skip;\nonWindows('shared folders', () => { it('opens a share', () => {}); it('closes a share', () => {}); });", {
      errors: [{ messageId: 'missing', data: { platforms: 'linux', suite: '__tests__/mcp/shares.test.ts', name: 'shared folders closes a share', stage: 'ci', platformList: '"linux", "darwin"' } }],
    }),
    // The full run checks a suite only against its own stage's entries.
    skipCase("(process.platform === 'win32' ? it : it.skip)('listed in the wrong stage', () => {});", { errors: [{ messageId: 'missing' }] }),
    skipCase("describe('x', () => { (os.platform() !== 'linux' ? test : test.skip)('not on linux', () => {}); });", { errors: [{ messageId: 'missing' }] }),
    skipCase("it.skipIf(process.platform === 'linux')('skips on linux', () => {});", { errors: [{ messageId: 'missing' }] }),
    skipCase("test.runIf(['win32', 'darwin'].includes(process.platform))('runs off linux', () => {});", { errors: [{ messageId: 'missing' }] }),
    skipCase("const onWindows = process.platform === 'win32' && process.env.CI !== '1' ? it : it.skip;\nonWindows('no reason given', () => {});", { errors: [{ messageId: 'missing' }] }),
    skipCase("const onWindows = process.platform === 'win32' ? it : it.skip;\nconst title = 'opens';\nonWindows(`${title} a share`, () => {});", { errors: [{ messageId: 'unnamed' }] }),
  ],
});

tester.run('action-icons-from-table', rules['action-icons-from-table'], {
  valid: [
    "import { ActionIcon } from '@/frontend/components/shared/actionIcons';",
    "import DeleteForeverRounded from '@mui/icons-material/DeleteForeverRounded';",
    "import EditNoteRounded from '@mui/icons-material/EditNoteRounded';",
    "import { AccountTreeRounded, CloseRounded } from '@mui/icons-material';",
    "export { CloseRounded } from '@mui/icons-material';",
  ],
  invalid: [
    { code: "import DeleteIcon from '@mui/icons-material/Delete';", errors: [{ messageId: 'useTable', data: { icon: 'Delete', action: 'Delete' } }] },
    { code: "import DeleteOutlined from '@mui/icons-material/DeleteOutlined';", errors: [{ messageId: 'useTable', data: { icon: 'DeleteOutlined', action: 'Delete' } }] },
    { code: "import { RefreshRounded, CloseRounded } from '@mui/icons-material';", errors: [{ messageId: 'useTable', data: { icon: 'RefreshRounded', action: 'Refresh' } }] },
    { code: "import { ReplayRounded as RetryIcon } from '@mui/icons-material';", errors: [{ messageId: 'useTable', data: { icon: 'ReplayRounded', action: 'Retry' } }] },
    { code: "import PlayArrowIcon from '@mui/icons-material/PlayArrow';", errors: [{ messageId: 'useTable', data: { icon: 'PlayArrow', action: 'Run' } }] },
    { code: "import { StopCircleRounded } from '@mui/icons-material';", errors: [{ messageId: 'useTable', data: { icon: 'StopCircleRounded', action: 'Stop' } }] },
    { code: "import DeleteIcon from '@mui/icons-material/esm/Delete';", errors: [{ messageId: 'useTable', data: { icon: 'Delete', action: 'Delete' } }] },
    { code: "import DeleteIcon from '@mui/icons-material/Delete.js';", errors: [{ messageId: 'useTable', data: { icon: 'Delete', action: 'Delete' } }] },
    { code: "export { RefreshRounded } from '@mui/icons-material';", errors: [{ messageId: 'useTable', data: { icon: 'RefreshRounded', action: 'Refresh' } }] },
    { code: "import * as Icons from '@mui/icons-material';", errors: [{ messageId: 'noNamespace' }] },
    { code: "export * from '@mui/icons-material';", errors: [{ messageId: 'noNamespace' }] },
  ],
});


const ui = (code, options = {}) => ({
  code,
  filename: '/repo/src/frontend/components/Row.tsx',
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  ...options,
});
const uiBad = (code, ...messageIds) => ui(code, { errors: messageIds.map((messageId) => ({ messageId })) });
const inShell = (code, shell) => ui(code, { filename: `/repo/src/frontend/components/ui/${shell}.tsx` });

tester.run('no-cut-text-without-full-text', rules['no-cut-text-without-full-text'], {
  valid: [
    ui('const view = <CutText lines={2}>{name}</CutText>;'),
    ui('const view = <Typography>{message}</Typography>;'),
    ui('const view = <Typography noWrap={false}>{message}</Typography>;'),
    ui("const style = { overflow: 'auto', textOverflow: 'clip' };"),
    inShell("const style = { textOverflow: 'ellipsis' };", 'CutText'),
  ],
  invalid: [
    uiBad('const view = <Typography noWrap>{name}</Typography>;', 'useCutText'),
    uiBad("const view = <Box sx={{ textOverflow: 'ellipsis', overflow: 'hidden' }}>{name}</Box>;", 'useCutText'),
    uiBad("const style = { textOverflow: { xs: 'ellipsis', md: 'clip' } };", 'useCutText'),
    uiBad("const style = { textOverflow: open ? 'clip' : 'ellipsis' };", 'useCutText'),
    uiBad('const style = { WebkitLineClamp: 2 };', 'useCutText'),
  ],
});

tester.run('no-floating-over-content', rules['no-floating-over-content'], {
  valid: [
    ui("const style = { position: 'sticky' };"),
    ui("const style = { position: { xs: 'static', md: 'sticky' } };"),
    inShell("const style = { position: 'fixed' };", 'UndoToast'),
  ],
  invalid: [
    uiBad("const style = { position: 'fixed', bottom: 16, right: 16 };", 'floating'),
    uiBad("const style = { position: { xs: 'fixed', md: 'static' } };", 'floating'),
    uiBad("const style = { position: open ? 'fixed' : 'static' };", 'floating'),
    uiBad('const view = <AppBar position="fixed" />;', 'floating'),
    uiBad('const view = <Fab>+</Fab>;', 'floating'),
  ],
});

tester.run('one-frame-around-pages', rules['one-frame-around-pages'], {
  valid: [
    ui("import { Box } from '@mui/material';"),
    ui("const style = { minHeight: 'var(--page-height)', top: 'calc(var(--page-top) + 16px)' };"),
  ],
  invalid: [
    uiBad("import { AppBar, Toolbar } from '@mui/material';", 'secondBar'),
    uiBad("import Bar from '@mui/material/AppBar';", 'secondBar'),
    uiBad("const style = { height: 'calc(100dvh - var(--app-bar-height))' };", 'noBar'),
    uiBad('const style = { top: `calc(${top}px + var(--active-subnav-height))` };', 'noBar'),
  ],
});

const inViews = (code, ...messageIds) => ({ ...uiBad(code, ...messageIds), filename: '/repo/src/frontend/appViews/Tiles.tsx' });
tester.run('views-stay-in-their-box', rules['views-stay-in-their-box'], {
  valid: [
    ui("import type { McpAppFrameHandle } from '@/frontend/components/Chat/McpAppFrame';"),
    ui('const view = <StandingView view={view} />;'),
    ui('list.append(row);'),
    { ...ui('box.remove();'), filename: '/repo/src/frontend/appViews/Tiles.tsx' },
  ],
  invalid: [
    uiBad("import { McpAppFrame } from './lazyAppFrame';", 'drawnTwice'),
    uiBad("import McpAppFrame from '@/frontend/components/Chat/McpAppFrame';", 'drawnTwice'),
    uiBad("const load = () => import('../Chat/McpAppFrame');", 'drawnTwice'),
    uiBad('place.moveBefore(view, null);', 'moved'),
    inViews('place.append(view);', 'moved'),
    inViews('list.insertBefore(tile, list.firstChild);', 'moved'),
  ],
});

tester.run('address-through-helper', rules['address-through-helper'], {
  valid: [
    ui("writeAddress('pushState', '/settings?section=people');"),
    ui("window.history.replaceState({ ...window.history.state, place }, '');"),
    ui('stack.pushState(null, undefined, address);'),
  ],
  invalid: [
    uiBad("window.history.pushState(null, '', addressOf(next));", 'direct'),
    uiBad("history.replaceState(null, '', here);", 'direct'),
  ],
});

tester.run('letter-keys-through-helper', rules['letter-keys-through-helper'], {
  valid: [
    ui("if (isShortcut(event, 'k')) search();"),
    ui("if (event.key === 'Escape' || event.key === '/') close();"),
  ],
  invalid: [
    uiBad("if (event.ctrlKey && event.key.toLowerCase() === 'k') search();", 'direct'),
    uiBad("if (event.ctrlKey && event.key === 'k') search();", 'direct'),
  ],
});

tester.run('no-blur-or-slow-motion', rules['no-blur-or-slow-motion'], {
  valid: [
    ui("const style = { transition: 'color 150ms ease', filter: 'none', backdropFilter: 'none' };"),
    ui("const style = { transitionDuration: '200ms' };"),
    ui('const view = <Collapse in timeout={150} />;'),
    ui('const view = <Snackbar timeout={6000} />;'),
  ],
  invalid: [
    uiBad("const style = { backdropFilter: 'blur(12px)' };", 'blur'),
    uiBad('const style = { filter: `blur(${size}px)` };', 'blur'),
    uiBad("const style = { transition: 'opacity 300ms ease' };", 'slow'),
    uiBad("const style = { transition: moving ? 'none' : `opacity 0.3s ${easing}` };", 'slow'),
    uiBad("const style = { animationDuration: '0.4s' };", 'slow'),
    uiBad('const view = <Fade in timeout={300}><p /></Fade>;', 'slow'),
    uiBad('const view = <Slide in timeout={{ enter: 150, exit: 400 }}><p /></Slide>;', 'slow'),
    uiBad('const view = <Grow in timeout="300"><p /></Grow>;', 'slow'),
  ],
});

tester.run('no-raw-colour-in-ui', rules['no-raw-colour-in-ui'], {
  valid: [
    ui('const style = { color: theme.palette.primary.main, boxShadow: theme.shadows[2], fontSize: theme.typography.body1.fontSize };'),
    ui("const style = { bgcolor: 'grey.100', border: '1px solid var(--line)', borderColor: 'divider', background: 'none' };"),
    ui("const view = <Box color='primary.main' />;"),
    ui('const view = <SvgIcon fontSize="small" />;'),
  ],
  invalid: [
    uiBad("const style = { color: '#5546d8' };", 'rawColour'),
    uiBad("const style = { backgroundColor: 'rgba(0,0,0,.2)' };", 'rawColour'),
    uiBad("const style = { bgcolor: dark ? '#111111' : 'background.paper' };", 'rawColour'),
    uiBad("const style = { bgcolor: { xs: 'white', md: 'transparent' } };", 'rawColour'),
    uiBad("const style = { border: '1px solid #cccccc' };", 'rawColour'),
    uiBad("const style = { borderTop: '1px solid red' };", 'rawColour'),
    uiBad('const style = { outline: `2px solid rgba(1, 2, 3, ${strength})` };', 'rawColour'),
    uiBad('const style = { backgroundImage: `linear-gradient(145deg, ${from}, ${to})` };', 'rawColour'),
    uiBad("const style = { borderColor: (theme) => alpha('#ffffff', 0.4) };", 'rawColour'),
    uiBad("const view = <Box bgcolor={active ? '#5546d8' : 'inherit'} />;", 'rawColour'),
    uiBad("const style = { boxShadow: active ? '0 1px 4px #000' : 'none', fontSize: '13px' };", 'rawShadow', 'rawFontSize'),
    uiBad('const style = { boxShadow: `0 6px 16px ${colour}` };', 'rawShadow'),
    uiBad('const style = { fontSize: { xs: 12, md: 14 } };', 'rawFontSize'),
  ],
});

tester.run('dialog-through-shell', rules['dialog-through-shell'], {
  valid: [
    ui("import { Question } from '@/frontend/components/ui';"),
    inShell("import { Dialog } from '@mui/material';", 'Question'),
    inShell("import Drawer from '@mui/material/Drawer';", 'Sheet'),
  ],
  invalid: [
    uiBad("import { Dialog } from '@mui/material';", 'useShell'),
    uiBad("import Dialog from '@mui/material/Dialog';", 'useShell'),
    uiBad("import { SwipeableDrawer } from '@mui/material';", 'useShell'),
    uiBad('const view = <dialog open />;', 'useShell'),
  ],
});

const names = [{ names: ['OpenRouter'] }];
tester.run('ui-text-from-catalogs', rules['ui-text-from-catalogs'], {
  valid: [
    ui("const view = <p title={t('row.help')}>{t('row.name')} · {count}%</p>;"),
    ui('const view = <code>Authorization</code>;'),
    ui('const view = <Card title="OpenRouter">OpenRouter</Card>;', { options: names }),
    ui('const view = <TextField placeholder="https://example.com/mcp" />;'),
    ui('const view = <TextField placeholder="npm start" />;'),
    ui('const view = <Button type="submit" variant="outlined">{kind === "all" ? t("a") : t("b")}</Button>;'),
    ui("const row = { label: t('row.name'), message: 'The file is gone' };"),
    ui("setProblem('chat.page.notReached'); search('Find this text');"),
  ],
  invalid: [
    uiBad('const view = <p>Loading page</p>;', 'fromCatalog'),
    uiBad("const view = <p>{busy ? 'Loading' : t('row.done')}</p>;", 'fromCatalog'),
    uiBad('const view = <p>{`${count} characters`}</p>;', 'fromCatalog'),
    uiBad('const view = <button aria-label="Close" />;', 'fromCatalog'),
    uiBad("const view = <button title={open ? 'Close' : 'Open'} />;", 'fromCatalog'),
    uiBad('const view = <TextField placeholder="Search your chats" />;', 'fromCatalog'),
    uiBad('const view = <TextField helperText="Optional" />;', 'fromCatalog'),
    uiBad("const choices = [{ value: 'a', label: 'Every folder' }];", 'fromCatalog'),
    uiBad("setNotice(ok ? 'All is saved' : t('row.failed'));", 'fromCatalog'),
    uiBad("toast.show('All is saved');", 'fromCatalog'),
  ],
});

tester.run('reason-through-helper', rules['reason-through-helper'], {
  valid: [
    ui('const view = <Reason>{error.message}</Reason>;'),
    ui('const view = <Reason says={failed.text}>{failed.reason}</Reason>;'),
    ui('const view = <p>{item.message}{failed && t("row.failed")}</p>;'),
    ui('const view = <div>{value.failed && <Reason says={t("row.failed")}>{value.failed}</Reason>}</div>;'),
    ui('const save = async () => { const answer = await service.save(); setRefused(answer.error); };'),
    ui('setError(reasonOf(error)); setMessage(ticket.message);'),
    ui('log.warn("no answer", error.message);'),
    ui("throw new ToldError(t('row.gone')); throw new Error('row is gone');"),
  ],
  invalid: [
    uiBad('const view = <p>{error.message}</p>;', 'raw'),
    uiBad('const view = <p>{run?.failure?.message}</p>;', 'raw'),
    uiBad("setError(cause instanceof Error ? cause.message : t('row.failed'));", 'raw'),
    uiBad('setProblem(String(err));', 'raw'),
    uiBad('const view = <Alert>{deletion.failed.text} {deletion.failed.reason}</Alert>;', 'raw'),
    uiBad("throw new Error(answer.error ?? t('row.gone'));", 'told'),
    uiBad('const view = <PlainText>{value.failed}</PlainText>;', 'raw'),
    uiBad("const view = <p>{t('row.failed')} {skills.failed}</p>;", 'raw'),
    uiBad('const view = <p>{result.error}</p>;', 'raw'),
    uiBad('const view = <p>{problem.detail}</p>;', 'raw'),
    uiBad("throw new Error(tRef.current('row.gone'));", 'told'),
    uiBad('setProblem(`${title}: ${loadError.message}`);', 'raw'),
  ],
});

tester.run('refusal-answered-whole', rules['refusal-answered-whole'], {
  valid: [
    'json(refusalOf(result), 400);',
    'json({ success: false, ...refusalOf(result) }, 400);',
    "json({ error: 'The name is missing.' }, 400);",
    "json({ error: refused.error, code: 'gone' }, 409);",
    'try { work(); } catch (error) { json({ error }, 500); }',
    'log({ error: result.error });',
  ],
  invalid: [
    'const { success, error } = await restart(name); json({ success, error });',
    'NextResponse.json({ error: result.error }, { status: 400 });',
    'NextResponse.json({ error: problem.reason }, { status: 409 });',
  ].map((code) => ({ code, errors: [{ messageId: 'partial' }] })),
});

tester.run('person-returns-through-helper', rules['person-returns-through-helper'], {
  valid: [
    'useOnReturn(load);',
    "input.addEventListener('focus', select);",
    "window.addEventListener('blur', leave);",
  ],
  invalid: [{ code: "window.addEventListener('focus', load);", errors: [{ messageId: 'ownListener' }] }],
});

tester.run('process-alive-through-helper', rules['process-alive-through-helper'], {
  valid: ["process.kill(pid, 'SIGTERM');", 'child.kill(0);', 'if (await isRuntimeProcessIdentityAlive(mark)) return;'],
  invalid: [
    { code: 'try { process.kill(pid, 0); } catch { release(); }', errors: [{ messageId: 'ownCheck' }] },
    { code: 'expect(() => process.kill(pid, 0)).toThrow();', options: ['tests'], errors: [{ messageId: 'inTests' }] },
  ],
});

tester.run('handoff-name-through-helper', rules['handoff-name-through-helper'], {
  valid: [
    'isHandoffToolName(name) || isSubflowToolName(name);',
    "if (!name.startsWith('handoff_to_')) skip();",
    "const handoff = kind === 'tool' && server === 'handoff';",
  ],
  invalid: [
    { code: "const passes = name === 'handoff' || name.startsWith('handoff_to_');", errors: [{ messageId: 'ownCheck' }] },
    { code: "const passes = tool.name.startsWith(PREFIX) || tool.name === 'handoff' || other;", errors: [{ messageId: 'ownCheck' }] },
    { code: "calls.filter(call => call.name !== 'handoff' && !call.name.startsWith('handoff_to_'));", errors: [{ messageId: 'ownCheck' }] },
  ],
});

tester.run('queue-through-helper', rules['queue-through-helper'], {
  valid: [
    'oneAfterTheOther(lanes, key, work);',
    'const open = pages.get(key) ?? Promise.reject(gone);',
    'const page = pages.get(key) ?? empty;',
    'const closed = closers.get(key)?.() ?? Promise.resolve();',
  ],
  invalid: [
    { code: 'const turn = (lanes.get(key) ?? Promise.resolve()).then(work);', errors: [{ messageId: 'ownQueue' }] },
    { code: 'const before = held ? tail : state.chains.get(key) ?? Promise.resolve();', errors: [{ messageId: 'ownQueue' }] },
  ],
});

tester.run('wheel-stop-through-listener', rules['wheel-stop-through-listener'], {
  valid: [
    ui('const view = <div onWheel={stay} />;'),
    ui('const stay = () => hold(); const view = <div onWheel={stay} />;'),
    ui('const view = <form onSubmit={event => event.preventDefault()} />;'),
  ],
  invalid: [
    uiBad('const view = <div onWheel={event => { event.preventDefault(); zoom(event); }} />;', 'passive'),
    uiBad('function View() { const zoom = event => event.preventDefault(); return <div onWheel={zoom} />; }', 'passive'),
  ],
});

tester.run('heard-as-seen', rules['heard-as-seen'], {
  valid: [
    ui("import StarRounded from '@mui/icons-material/StarRounded'; const view = <StarRounded titleAccess={t('ui.list.starred')} />;"),
    ui("import { StarRounded } from '@mui/icons-material'; const view = <button aria-label={name}><StarRounded /></button>;"),
    ui('const view = <><Field type="search" /><Found search={search} count={found.length} /></>;'),
    ui('const view = <><input type="search" /><span role="status">{count}</span></>;'),
    ui('const view = <SearchField search={search} found={found.length} />;'),
  ],
  invalid: [
    uiBad("import StarRounded from '@mui/icons-material/StarRounded'; const view = <StarRounded role='img' aria-label={starred} />;", 'icon'),
    uiBad("import { ListSubheader } from '@mui/material';", 'heading'),
    uiBad('const view = <><Field type="search" /><List /></>;', 'search'),
  ],
});
