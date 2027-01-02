import { jsonIn } from './jsonInGuide';
import { appOfAddCommand, appsOfOtherClient, commandIn, tomlIn } from './otherClients';

/** What a person typed or pasted to add an app: an address, a GitHub link, a command, a config or words to search for. */
export type PastedSource =
  | { kind: 'github'; repositoryUrl: string }
  | { kind: 'address'; url: string }
  /** `env` are the values that stood before the command. */
  | { kind: 'command'; text: string; env?: Record<string, string> }
  | { kind: 'config'; text: string }
  | { kind: 'search'; text: string };

/** Why something cannot be added, in words for the person who pasted it. The text of any other error is for the log. */
export class PastedSourceError extends Error {}

const PACKAGE_RUNNERS = ['npx', 'npm', 'uvx', 'pipx', 'bunx', 'dnx'];
const PROGRAM_RUNNERS = ['node', 'python', 'python3', 'docker', 'bun', 'deno', 'cargo', 'go', 'java', 'dotnet', 'ruby'];
const RUNNERS = new Set([...PACKAGE_RUNNERS, ...PROGRAM_RUNNERS]);
const RUNNERS_THAT_ARE_NO_WORDS = new Set(PACKAGE_RUNNERS);

const programName = (command: string) =>
  command.replace(/\\/g, '/').split('/').pop()?.replace(/\.(exe|cmd)$/i, '').toLowerCase() ?? '';

/** Whether FLUJO knows how to start this program, such as npx or docker. */
export const isKnownRunner = (command: string) => RUNNERS.has(programName(command));

export function remoteUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/** `github:` links, plain ones and those without a scheme. */
export function githubRepositoryUrl(value: string): string | null {
  const text = value.trim().replace(/^github:(?=https?:)/, '').replace(/^(?=(?:www\.)?github\.com\/)/i, 'https://');
  if (/\s/.test(text)) return null;
  const url = remoteUrl(text.replace(/^git@github\.com:/i, 'https://github.com/'));
  return url && /(^|\.)github\.com$/i.test(url.hostname) ? url.toString() : null;
}

const REVERSED_DOMAIN = /^(?:ai|app|com|dev|io|net|org)\./i;
const ADDRESS_WITHOUT_SCHEME = /^(?:localhost|(?:[\w-]+\.)+[a-z]{2,})(?::\d+)?\/\S*$|^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}):\d+\S*$/i;

function addressIn(text: string): string | null {
  if (/\s/.test(text)) return null;
  if (remoteUrl(text)) return text;
  if (REVERSED_DOMAIN.test(text) || !ADDRESS_WITHOUT_SCHEME.test(text)) return null;
  return `${/^(?:localhost|\d)/i.test(text) ? 'http' : 'https'}://${text}`;
}

/** "docker run x" is a command, "docker containers" are words to search for. */
function isCommand(text: string): boolean {
  const [, quoted, bare, next = ''] = text.match(/^(?:["']([^"']+)["']|(\S+))\s*(\S*)/) ?? [];
  const program = quoted ?? bare ?? '';
  if (!next || !isKnownRunner(program)) return false;
  return /[\\/]|\.(?:exe|cmd)$/i.test(program)
    || RUNNERS_THAT_ARE_NO_WORDS.has(programName(program))
    || /^-|[./\\:@]|^(?:run|exec|x|tool)$/.test(next);
}

/** A long command in a guide goes on in the next line. */
const LINE_GOES_ON = /\s*[\\`^]\r?\n\s*/g;
const inOneLine = (text: string) => text.replace(LINE_GOES_ON, ' ');
const CODE_FENCE = /^```[^\n]*\n([\s\S]*?)\n?```$/;

/** The config of Claude or another program, in a file or a pasted part of one, as JSON that every reader takes. */
export function configIn(text: string): string | undefined {
  const found = jsonIn(text) ?? tomlIn(text) ?? appOfAddCommand(inOneLine(text));
  if (found && Object.keys(found).length) return JSON.stringify(appsOfOtherClient(found));
  return text.startsWith('{') ? text : undefined;
}

export function readPastedSource(value: string): PastedSource {
  const text = value.trim().replace(CODE_FENCE, '$1').trim();
  const config = configIn(text);
  if (config) return { kind: 'config', text: config };
  const repositoryUrl = githubRepositoryUrl(text);
  if (repositoryUrl) return { kind: 'github', repositoryUrl };
  const url = addressIn(text);
  if (url) return { kind: 'address', url };
  const { command, env } = commandIn(inOneLine(text));
  return isCommand(command) ? { kind: 'command', text: command, ...(env ? { env } : {}) } : { kind: 'search', text };
}
