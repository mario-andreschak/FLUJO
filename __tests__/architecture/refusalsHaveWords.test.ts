/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { fleetProblemMessageRows } from '@/frontend/i18n/catalogs/fleetProblems';
import { PROBLEM_CODES } from '@/shared/problemCodes';

/** Codes no page shows: who reads them instead. A code a person meets gets a row `problem.<code>` and a place in PROBLEM_CODES. */
const READ_BY_A_PROGRAM: Readonly<Record<string, string>> = {
  OPERATIONS_UNAVAILABLE: 'npm run operations:inspect',
  SNAPSHOT_FAILED: 'the program that keeps cloud workers',
  WORKER_NOT_READY: 'the program that keeps cloud workers',
  WORKSPACE_NOT_NAMED: 'a program that calls without the name of a workspace',
  TOKEN_SCOPE_MISSING: 'a program that calls with an API token',
  execution_extension: 'a run inside another program; its pages are never open',
  original_owner_invalid_input: 'the program of the original owner',
  original_owner_unavailable: 'the program of the original owner',
  REMOTE_VOICE_ORIGIN_UNAVAILABLE: 'the voice of the avatar, which says it with its own words',
  avatar_remote_unavailable: 'the voice of the avatar, which says it with its own words',
  voice_unavailable: 'the voice of the avatar, which says it with its own words',
  OWNER_AUTH_UNAVAILABLE: 'workspaceDiscovery.ts, which opens a page of its own',
  WORKSPACE_LAYOUT_PREPARING: 'workspaceDiscovery.ts, which opens a page of its own',
  WORKSPACE_LAYOUT_UNAVAILABLE: 'workspaceDiscovery.ts, which opens a page of its own',
  VALUES_CHANGED_MEANWHILE: 'sharedValues.ts, which shows the values of the other person',
  encryption_locked: 'encryptionLock.ts, which asks for the password',
  credential_migration_required: 'the person who starts FLUJO, on the command line',
  sign_in_code_invalid: 'antigravityProblemText.ts, which has a row of its own',
  'app-view-address': 'an app that shows its own page',
  error: 'the status says it',
  forbidden: 'the status says it',
  not_found: 'the status says it',
  validation: 'the status says it',
  not_authenticated: 'NameAndGive.tsx, which opens the account',
  unauthorized: 'NameAndGive.tsx, which opens the account',
  unconfirmed: 'NameAndGive.tsx, which opens the account',
};

const root = process.cwd();
const sourceFiles = (folder: string): string[] => fs.readdirSync(folder, { recursive: true, encoding: 'utf8' })
  .filter((file) => /\.tsx?$/.test(file)).map((file) => path.join(folder, file));
const told = new Set([
  ...PROBLEM_CODES,
  ...Object.keys(fleetProblemMessageRows).flatMap((key) => /^fleet\.problemCode\.([^.]+)$/.exec(key)?.[1] ?? []),
]);

function textsIn(value: ts.Node): string[] {
  if (ts.isStringLiteralLike(value)) return [value.text];
  if (ts.isConditionalExpression(value)) return [...textsIn(value.whenTrue), ...textsIn(value.whenFalse)];
  if (ts.isAsExpression(value) || ts.isSatisfiesExpression(value) || ts.isParenthesizedExpression(value)) return textsIn(value.expression);
  return [];
}

/** The codes of every answer of the form `{ error, code }` in a file. */
function codesAnswered(file: string): string[] {
  const codes: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const parts = new Map(node.properties.map((part) => [part.name?.getText(), part]));
      const code = parts.get('code');
      if (parts.has('error') && code && ts.isPropertyAssignment(code)) codes.push(...textsIn(code.initializer));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true));
  return codes;
}

const files = ['src/app', 'src/backend', 'src/utils'].flatMap((folder) => sourceFiles(path.join(root, folder)));

describe('a page can tell the person every reason FLUJO names', () => {
  it('has a sentence for each code an answer carries', () => {
    const without = files.flatMap((file) => codesAnswered(file)
      .filter((code) => !told.has(code) && !(code in READ_BY_A_PROGRAM))
      .map((code) => `${code} (${path.relative(root, file).replaceAll('\\', '/')}): add problem.${code} in seven languages and the code to PROBLEM_CODES`));
    expect(without).toEqual([]);
  });

  it('names no reason the server never gives', () => {
    const server = [...files, ...sourceFiles(path.join(root, 'src/shared'))]
      .filter((file) => !file.endsWith('problemCodes.ts'))
      .map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    const beginnings = [...new Set([...server.matchAll(/refusal\(`([\w-]+-)\$\{/g)].map(([, beginning]) => beginning))];
    const isGiven = (code: string) => server.includes(`'${code}'`)
      || beginnings.some((beginning) => code.startsWith(beginning) && new RegExp(`'${code.slice(beginning.length)}'|\\b${code.slice(beginning.length)}:`).test(server));
    expect(PROBLEM_CODES.filter((code) => !isGiven(code))).toEqual([]);
  });

  it('keeps no code in the list for programs that nobody answers', () => {
    const answered = new Set(files.flatMap(codesAnswered));
    expect(Object.keys(READ_BY_A_PROGRAM).filter((code) => !answered.has(code))).toEqual([]);
  });
});
