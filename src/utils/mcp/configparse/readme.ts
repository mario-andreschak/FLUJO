import type { MCPStdioConfig } from '@/shared/types/mcp';
import { processPathLikeArgument } from '@/utils/mcp/processPathLikeArgument';
import { mcpValueRecord } from '@/utils/mcp/values';

export interface ReadmeConfig {
  /** How the app is started, when the README says so. */
  config?: Partial<MCPStdioConfig>;
  /** From a block of settings for the app, not from a command line in the text. */
  isExplicit: boolean;
  installCommand: string;
  buildCommand: string;
}

type Start = Pick<MCPStdioConfig, 'command'> & { args: string[]; env: Exclude<MCPStdioConfig['env'], undefined> };
type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Every block of the README in which `label` matches what stands behind the opening marks. */
const blocksOf = (readme: string, label: RegExp): string[] =>
  Array.from(readme.matchAll(/^[ \t]*```[ \t]*([\w-]*)[^\n]*\n([\s\S]*?)^[ \t]*```/gm))
    .filter(([, name]) => label.test(name)).map(([, , text]) => text.trim());

const COMMENT = /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const LAST_COMMA = /("(?:\\.|[^"\\])*")|,(?=\s*(?:[}\]]|$))/g;

/** Guides often show a part of the file, without the braces around it, and with remarks in it. */
function jsonIn(block: string): JsonObject | undefined {
  const text = block.replace(COMMENT, '$1').replace(LAST_COMMA, '$1');
  for (const candidate of [text, `{${text}}`]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isObject(parsed)) return parsed;
    } catch { continue; }
  }
  return undefined;
}

function envOf(env: unknown): Start['env'] {
  const values: JsonObject = {};
  for (const [name, value] of Object.entries(isObject(env) ? env : {})) {
    if (!isObject(value)) values[name] = String(value ?? '');
    else if (typeof value.value === 'string' && isObject(value.metadata)) values[name] = value;
  }
  return mcpValueRecord(values);
}

function startOf(value: unknown, needsArgs: boolean): Start | undefined {
  if (!isObject(value) || typeof value.command !== 'string' || !value.command.trim()) return undefined;
  if (value.args === undefined ? needsArgs : !Array.isArray(value.args) || !value.args.every(arg => typeof arg === 'string')) return undefined;
  const args = (value.args ?? []) as string[];
  const isWrapped = /^cmd(\.exe)?$/i.test(value.command) && args.length > 1 && /^\/c$/i.test(args[0]);
  return { command: isWrapped ? args[1] : value.command, args: isWrapped ? args.slice(2) : args, env: envOf(value.env) };
}

function startsIn(block: string, name: string): Start[] {
  const root = jsonIn(block);
  if (!root) return [];
  const apps = [root.mcpServers, root.servers, root.context_servers, isObject(root.mcp) ? root.mcp.servers : undefined].find(isObject);
  const entries = Object.entries(apps ?? { [name]: root, ...root });
  return entries.sort(([a], [b]) => Number(b === name) - Number(a === name))
    .flatMap(([, value]) => startOf(value, !apps) ?? []);
}

const EXAMPLE = /path[\\/_]to(?:[\\/]|$)|[\\/](?:users|home)[\\/](?:user(?:name)?|you|me)(?:[\\/]|$)|<[^<>]+>|\$\{(?!env:|global:)[^}]+\}|(?:^|[\\/=])your[-_ ]|\.{3}|x{4,}|@example\./i;
const CODE_FILE = /\.(?:[cm]?js|ts|py|rb|jar|sh|exe|dll)$/i;
const PLACE_OF_THE_APP = new Set(['--directory', '--project', '--prefix', '--cwd', '-C']);

const examplesIn = ({ args, env }: Start) =>
  [...args, ...Object.values(env).map(value => typeof value === 'string' ? value : value.value)].filter(text => EXAMPLE.test(text)).length;

const programOf = (command: string) => command.split(/[\\/]/).pop()?.replace(/\.(exe|cmd)$/i, '').toLowerCase();

/** Published package runners manage their own dependencies, outside the clone. */
export function isPublishedPackageRunner(command: string, args: string[] = []): boolean {
  const program = programOf(command);
  const runner = program === 'uvx' || program === 'npx' || program === 'pipx'
    || (program === 'uv' && args[0] === 'tool' && args[1] === 'run');
  const what = args.find(arg => !arg.startsWith('-')) ?? '';
  return runner && !/^(?:\.{1,2}(?:[\\/]|$)|[\\/]|[A-Za-z]:[\\/]|file:)/i.test(what);
}

/** What needs the least comes first: a published package, then other programs, then a container program. */
function effortOf(start: Start): number {
  if (isPublishedPackageRunner(start.command, start.args)) return 0;
  return /^(?:docker|podman)$/.test(programOf(start.command) ?? '') ? 2 : 1;
}

/** Values that only show how it is done are asked for. Where the files of the app are is known: in its folder. */
function withQuestions(start: Start, name: string): Partial<MCPStdioConfig> {
  const env = { ...start.env };
  const requiredValues: string[] = [];
  const isInClone = !isPublishedPackageRunner(start.command, start.args);
  const ask = (variable: string) => {
    if (requiredValues.includes(variable)) return undefined;
    requiredValues.push(variable);
    env[variable] ??= '';
    return `\${env:${variable}}`;
  };
  const args: string[] = [];
  for (const arg of start.args) {
    const flag = args.at(-1)?.startsWith('-') ? args.at(-1) : undefined;
    if (isInClone && CODE_FILE.test(arg) && /[\\/]/.test(arg)) args.push(processPathLikeArgument(arg, name));
    else if (!EXAMPLE.test(arg)) args.push(arg);
    else if (isInClone && flag && PLACE_OF_THE_APP.has(flag)) args.push('.');
    else {
      const [option, value] = /^-[^=]+=/.test(arg) ? [arg.slice(0, arg.indexOf('=')), true] : [flag, false];
      const question = ask(option ? `MY_${option.replace(/^-+/, '').replace(/[^a-z0-9]+/gi, '_').toUpperCase()}` : 'MY_FOLDER');
      if (question) args.push(value ? `${option}=${question}` : question);
      else if (flag && !value) args.pop();
    }
  }
  for (const [variable, value] of Object.entries(env)) {
    if (!EXAMPLE.test(typeof value === 'string' ? value : value.value)) continue;
    env[variable] = typeof value === 'string' ? '' : { ...value, value: '' };
    requiredValues.push(variable);
  }
  return { transport: 'stdio', command: start.command, args, env, ...(requiredValues.length ? { requiredValues } : {}) };
}

const LINE = {
  install: /^(?:\.\/)?(?:install|setup)\.(?:bat|sh)$|^(?:(?:npm|pip|yarn|pnpm|uv|gem|cargo|apt|apt-get|brew) install)(?: [\w.-]+)*$/,
  build: /^(?:\.\/)?build\.(?:bat|sh)$|^(?:npm run|npx|yarn|pnpm|vite|webpack|gradle|mvn|cargo) build(?: [\w-]+)*$/,
  start: /^(?:(?:\.\/)?run\.(?:bat|sh)|(?:npm|yarn|pnpm) start|(?:python3?|node) \S.*)$/,
};

/** What a README says about its app. Words of the running text are never a command. */
export function configFromReadme(readme: string, name: string): ReadmeConfig {
  const lines = blocksOf(readme, /^(?:|bash|sh|shell|console|cmd|batch|powershell)$/i)
    .flatMap(block => block.split('\n')).map(line => line.trim().replace(/^[$>] /, ''));
  const line = (kind: keyof typeof LINE) => lines.find(text => LINE[kind].test(text)) ?? '';
  const [start] = blocksOf(readme, /^(?:|jsonc?|json5)$/i).flatMap(block => startsIn(block, name))
    .map((found, place) => ({ found, order: [effortOf(found), examplesIn(found), place] }))
    .sort((a, b) => a.order.map((part, at) => part - b.order[at]).find(Boolean) ?? 0);
  const commands = { installCommand: line('install'), buildCommand: line('build') };
  if (start) return { config: withQuestions(start.found, name), isExplicit: true, ...commands };
  const [command, ...args] = line('start').split(/\s+/);
  return { ...(command ? { config: withQuestions({ command, args, env: {} }, name) } : {}), isExplicit: false, ...commands };
}
