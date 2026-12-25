import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const src = path.resolve(__dirname, '../../src');
const START = ['app/layout.tsx', 'app/(chats)/layout.tsx', 'app/(chats)/page.tsx'].map(file => path.join(src, file));

/** What only some pages need, or a chat that is open. The start carried most of it before. */
const TOO_HEAVY = [
  'src/frontend/i18n/messages.ts', 'src/frontend/chat/talk/ChatTalk.tsx', 'src/frontend/chat/setup/SetupSheet.tsx',
  'src/frontend/chat/setup/ConnectSheet.tsx', 'src/frontend/components/Chat/McpAppFrame.tsx',
  'react-markdown', 'highlight.js', 'js-yaml', 'zod', '@modelcontextprotocol', 'crypto-js', '@xyflow/react', 'three',
];

/** Without what is only imported for its types: a script does not hold it either. */
const importsOf = (file: string): string[] => {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX },
  });
  return [...outputText.matchAll(/^(?:import|export)\b[^'";]*['"]([^'"]+)['"]/gm)].map(([, asked]) => asked);
};

const fileOf = (from: string, asked: string): string | undefined => {
  if (!/^(@\/|\.)/.test(asked)) return undefined;
  const base = asked.startsWith('@/') ? path.join(src, asked.slice(2)) : path.resolve(path.dirname(from), asked);
  return ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(end => base + end).find(file => existsSync(file) && statSync(file).isFile());
};

/** Everything the scripts of the start hold, each with the file that first brought it. */
const broughtBy = new Map<string, string | undefined>(START.map(file => [file, undefined]));
for (const file of broughtBy.keys()) {
  if (!path.isAbsolute(file) || !/\.tsx?$/.test(file)) continue;
  for (const asked of importsOf(file)) {
    const brought = fileOf(file, asked) ?? asked;
    if (!broughtBy.has(brought)) broughtBy.set(brought, file);
  }
}

const nameOf = (brought: string) => (path.isAbsolute(brought) ? path.relative(path.dirname(src), brought).split(path.sep).join('/') : brought);
const wayTo = (name: string) => {
  const way: string[] = [];
  let step = [...broughtBy.keys()].find(brought => nameOf(brought) === name || nameOf(brought).startsWith(`${name}/`));
  while (step) {
    way.unshift(nameOf(step));
    step = broughtBy.get(step);
  }
  return way;
};

it('knows what the start holds', () => {
  expect(wayTo('src/frontend/components/AppWrapper.tsx')).toEqual(['src/app/layout.tsx', 'src/frontend/components/AppWrapper.tsx']);
  expect(wayTo('src/frontend/chat/ChatPage.tsx')).not.toEqual([]);
  expect(wayTo('react')).not.toEqual([]);
});

it.each(TOO_HEAVY)('does not load %s with the start: `lazyOptional` or `lazyEssential` brings it where it is shown', name => {
  expect(wayTo(name)).toEqual([]);
});
