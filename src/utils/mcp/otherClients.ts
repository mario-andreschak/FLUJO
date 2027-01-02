import { parse as parseToml } from 'smol-toml';
import { isObject } from './jsonInGuide';

type Entry = Record<string, unknown>;

/** Where Zed, Codex, Visual Studio Code and OpenCode keep their apps. */
const PLACES = ['context_servers', 'mcp_servers', 'servers', 'mcp'] as const;

const isListOfApps = (value: unknown): value is Record<string, Entry> =>
  isObject(value) && Object.keys(value).length > 0 && Object.values(value).every(isObject);

const textsIn = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : [];

/** `cmd /c npx …` is how guides for Windows write `npx …`. */
function withoutShell(command: string, args: string[]): { command: string; args: string[] } {
  const isShell = /^(?:.*[\\/])?cmd(?:\.exe)?$/i.test(command) && /^\/c$/i.test(args[0] ?? '') && args.length > 1;
  return isShell ? { command: args[1], args: args.slice(2) } : { command, args };
}

/** One app as Claude writes it down, whoever wrote it. */
function inClaudeWords(entry: Entry): Entry {
  const { environment, enabled, http_headers: headers, ...kept } = entry;
  const named = {
    ...kept,
    ...(isObject(environment) ? { env: environment } : {}),
    ...(isObject(headers) ? { headers } : {}),
    ...(enabled === false ? { disabled: true } : {}),
    ...(kept.type === 'local' ? { type: 'stdio' } : kept.type === 'remote' ? { type: 'http' } : {}),
  };
  const { command } = kept;
  if (Array.isArray(command)) return { ...named, ...withoutShell(String(command[0] ?? ''), textsIn(command.slice(1))) };
  if (isObject(command)) return { ...named, ...withoutShell(String(command.path ?? ''), textsIn(command.args)), ...(isObject(command.env) ? { env: command.env } : {}) };
  return typeof command === 'string' && Array.isArray(kept.args) ? { ...named, ...withoutShell(command, textsIn(kept.args)) } : named;
}

const inClaudeFormat = (apps: Record<string, Entry>) => ({ mcpServers: Object.fromEntries(Object.entries(apps).map(([name, entry]) => [name, inClaudeWords(entry)])) });

/** The apps in the settings of another program, in the format of Claude. What is in that format already stays as it is. */
export function appsOfOtherClient(found: Entry): Entry {
  if (isListOfApps(found.mcpServers)) return inClaudeFormat(found.mcpServers);
  for (const place of PLACES) {
    const apps = found[place];
    if (isListOfApps(apps)) return place === 'mcp' && isListOfApps(apps.servers) ? inClaudeFormat(apps.servers) : inClaudeFormat(apps);
  }
  return found;
}

/** The settings of Codex are TOML. */
export function tomlIn(text: string): Entry | undefined {
  if (!/^\s*\[mcp_servers\b/m.test(text)) return undefined;
  try {
    return parseToml(text);
  } catch {
    return undefined;
  }
}

const WORD = /(?:"(?:\\"|[^"])*"|'[^']*'|[^\s"'])+/g;
const unquoted = (word: string) => word.replace(/"((?:\\"|[^"])*)"|'([^']*)'/g, (_all, double?: string, single?: string) => double?.replace(/\\"/g, '"') ?? single ?? '');
export const wordsOf = (line: string): string[] => (line.match(WORD) ?? []).map(unquoted);

const ADDING = /^(?:claude|codex|gemini)\s+mcp\s+(add|add-json)\s+/;
const SWITCHES = new Set(['--trust']);
const isAddress = (word: string | undefined) => /^(?:https?|wss?):\/\//i.test(word ?? '');

function pair(text: string, sign: string): [string, string] {
  const at = text.indexOf(sign);
  return at < 0 ? [text.trim(), ''] : [text.slice(0, at).trim(), text.slice(at + 1).trim()];
}

/** The app that `claude mcp add …`, `codex mcp add …` or `gemini mcp add …` would add. */
export function appOfAddCommand(text: string): Entry | undefined {
  const way = ADDING.exec(text)?.[1];
  if (!way) return undefined;
  const words = wordsOf(text.replace(ADDING, ''));
  const [env, headers]: Record<string, string>[] = [{}, {}];
  const plain: string[] = [];
  let transport: string | undefined;
  while (words.length) {
    const word = words.shift()!;
    if (word === '--') { plain.push(...words.splice(0)); break; }
    if (!word.startsWith('-')) {
      plain.push(word);
      if (way === 'add' && plain.length === 2 && !isAddress(word)) plain.push(...words.splice(0));
      continue;
    }
    if (SWITCHES.has(word)) continue;
    const [option, joined] = word.startsWith('--') && word.includes('=') ? pair(word, '=') : [word, undefined];
    const value = joined ?? words.shift() ?? '';
    if (option === '-e' || option === '--env') { const [name, content] = pair(value, '='); env[name] = content; }
    if (option === '-H' || option === '--header') { const [name, content] = pair(value, ':'); headers[name] = content; }
    if (option === '-t' || option === '--transport') transport = value;
    if (option === '--url') plain.push(value);
  }
  const [name, target, ...args] = plain;
  if (!name || !target) return undefined;
  if (way === 'add-json') {
    try {
      const entry: unknown = JSON.parse(target);
      return isObject(entry) ? inClaudeFormat({ [name]: entry }) : undefined;
    } catch {
      return undefined;
    }
  }
  const entry = isAddress(target)
    ? { type: transport ?? (/^wss?:/i.test(target) ? 'ws' : 'http'), url: target, ...(Object.keys(headers).length ? { headers } : {}) }
    : { command: target, args };
  return inClaudeFormat({ [name]: { ...entry, ...(Object.keys(env).length ? { env } : {}) } });
}

const VALUE_BEFORE = /^(?:(?:export|set)\s+|\$env:)?([A-Za-z_]\w*)\s*=\s*("[^"]*"|'[^']*'|[^\s&;]*)\s*(?:&&|;)?\s*/;
const SHELL_BEFORE = /^cmd(?:\.exe)?\s+\/c\s+/i;

/** `KEY=x npx …` and `cmd /c npx …`: the command itself, and the values it gets. */
export function commandIn(line: string): { command: string; env?: Record<string, string> } {
  const env: Record<string, string> = {};
  let command = line.replace(/^[$>]\s+/, '');
  for (let found = VALUE_BEFORE.exec(command); found; found = VALUE_BEFORE.exec(command)) {
    env[found[1]] = unquoted(found[2]);
    command = command.slice(found[0].length);
  }
  return { command: command.replace(SHELL_BEFORE, ''), ...(Object.keys(env).length ? { env } : {}) };
}
