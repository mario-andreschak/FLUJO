import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const src = path.resolve(__dirname, '../../src');
const START = ['app/layout.tsx', 'app/(chats)/layout.tsx', 'app/(chats)/page.tsx'];
const VIEW_OF_AN_APP = 'src/frontend/components/Chat/McpAppFrame.tsx';

/** What a page shows only after a click, or not at all. Each of them was in the scripts of that page before. */
const TOO_HEAVY: Array<[page: string, files: string[], parts: string[]]> = [
  ['the start', START, [
    'src/frontend/i18n/messages.ts', 'src/frontend/chat/talk/ChatTalk.tsx', 'src/frontend/chat/WhatGoesOn.tsx', 'src/frontend/chat/setup/SetupSheet.tsx',
    'src/frontend/chat/setup/ConnectSheet.tsx', 'src/frontend/chat/setup/ConnectPages.tsx', 'src/frontend/chat/setup/SignInPages.tsx',
    'src/frontend/chat/setup/KeyForm.tsx', 'src/frontend/chat/setup/LocalAis.tsx', VIEW_OF_AN_APP,
    'react-markdown', 'highlight.js', 'js-yaml', 'zod', '@modelcontextprotocol', 'crypto-js', '@xyflow/react', 'three', 'slate',
  ]],
  ['the agents', ['frontend/components/Agents/AgentsPage.tsx'], ['@xyflow/react', 'src/frontend/components/Packages/PackageWizard.tsx']],
  ['the automations', ['frontend/components/automations/AutomationsPage.tsx'], ['@xyflow/react', 'slate']],
  ['the apps', ['frontend/components/mcp/page/AppsPage.tsx'], [VIEW_OF_AN_APP, 'slate']],
  ['the AI models', ['frontend/components/models/page/AiModelsPage.tsx'], ['slate']],
  ['the machines', ['frontend/components/Fleet/page/MachinesPage.tsx'], ['@xyflow/react']],
  ['the settings', ['frontend/components/Settings/index.tsx'], ['zod']],
];

/** Without what is only imported for its types: a script does not hold it either. */
const importsOf = (file: string): string[] => {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX },
  });
  return [...outputText.matchAll(/^(?:import|export)\b[^'";(]*['"]([^'"]+)['"]/gm)].map(([, asked]) => asked);
};

const fileOf = (from: string, asked: string): string | undefined => {
  if (!/^(@\/|\.)/.test(asked)) return undefined;
  const base = asked.startsWith('@/') ? path.join(src, asked.slice(2)) : path.resolve(path.dirname(from), asked);
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(end => base + end).find(file => existsSync(file) && statSync(file).isFile());
};

/** Everything the scripts of these files hold, each with the file that first brought it. */
const holds = (files: string[]) => {
  const broughtBy = new Map<string, string | undefined>(files.map(file => [path.join(src, file), undefined]));
  for (const file of broughtBy.keys()) {
    if (!path.isAbsolute(file) || !/\.tsx?$/.test(file)) continue;
    for (const asked of importsOf(file)) {
      const brought = fileOf(file, asked) ?? asked;
      if (!broughtBy.has(brought)) broughtBy.set(brought, file);
    }
  }
  return broughtBy;
};

const nameOf = (brought: string) => (path.isAbsolute(brought) ? path.relative(path.dirname(src), brought).split(path.sep).join('/') : brought);
const wayTo = (name: string, broughtBy: ReturnType<typeof holds>) => {
  const way: string[] = [];
  let step = [...broughtBy.keys()].find(brought => nameOf(brought) === name || nameOf(brought).startsWith(`${name}/`));
  while (step) {
    way.unshift(nameOf(step));
    step = broughtBy.get(step);
  }
  return way;
};

it('knows what the start holds', () => {
  const start = holds(START);
  expect(wayTo('src/frontend/components/AppWrapper.tsx', start)).toEqual(['src/app/layout.tsx', 'src/frontend/components/AppWrapper.tsx']);
  expect(wayTo('src/frontend/chat/ChatPage.tsx', start)).not.toEqual([]);
  expect(wayTo('react', start)).not.toEqual([]);
});

it.each(TOO_HEAVY)('%s bring what a click opens with `lazyOptional` or `lazyEssential`, where it is shown', (_page, files, parts) => {
  const broughtBy = holds(files);
  expect(wayTo('react', broughtBy)).not.toEqual([]);
  expect(parts.map(part => wayTo(part, broughtBy)).filter(way => way.length > 0)).toEqual([]);
});
