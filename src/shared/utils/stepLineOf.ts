import { ownStepName } from '@/utils/shared/stepNames';
import { HANDOFF_TOOL_PREFIX, SUBFLOW_TOOL_PREFIX } from './handoffNaming';

/** What `stepLineOf` needs to know about one step. */
export interface StepFacts {
  toolName: string;
  /** JSON as the AI wrote it. It may be cut off. */
  arguments?: string;
  /** The app the tool belongs to, when the name of the tool does not say it. */
  app?: string;
  /** The name a person knows that app by. */
  appShownAs?: string;
  helperName?: string;
  /** The step of the agent the work was passed on to, as the person called it. Empty when nobody named it. */
  goesTo?: string;
}

/** A sentence of the catalogs: its key and what goes into it. */
export interface StepSentence {
  key: `chat.step.${
    | 'read' | 'readFiles' | 'wrote' | 'changed' | 'changedFiles' | 'createdFolder' | 'createdFolders' | 'deleted' | 'deletedFiles'
    | 'ran' | 'ranCommand' | 'waited' | 'stopped' | 'ranScript'
    | 'searched' | 'searchedFiles' | 'searchedWeb' | 'searchedWebFor' | 'looked' | 'lookedAround'
    | 'opened' | 'openedPage' | 'usedBrowser' | 'todo' | 'askedYou' | 'askedHelper' | 'askedNamedHelper'
    | 'wentOn' | 'wentOnNext' | 'ranWorkflow' | 'startedTeam' | 'lookedForTools' | 'used' | 'usedInApp' | 'usedTool' | 'thought' | 'summarized'}`;
  values?: Record<string, string>;
}

type Word = StepSentence['key'] extends `chat.step.${infer Name}` ? Name : never;

/** A step in the language of the person, or in the words of the program that works. `isNow`: it goes on. */
export function sayStep(
  step: StepSentence | string,
  t: (key: StepSentence['key'] | `chat.step.now.${Word}`, values?: StepSentence['values']) => string,
  isNow: boolean,
) {
  if (typeof step === 'string') return step;
  return t(isNow ? `chat.step.now.${step.key.slice('chat.step.'.length) as Word}` : step.key, step.values);
}

type Kind =
  | 'read' | 'write' | 'change' | 'folder' | 'delete' | 'run' | 'wait' | 'stop' | 'script' | 'search' | 'look' | 'web' | 'page'
  | 'todo' | 'ask' | 'helper' | 'workflow' | 'team' | 'tools';

const toolsOfKind: Record<Kind, string> = {
  read: 'read read_file read_text_file read_media_file read_multiple_files read_many_files read_resource '
    + 'read_mcp_resource view view_file view_image view_file_outline view_code_item notebook_read open_file',
  write: 'write write_file write_to_file create_file write_resource',
  change: 'edit edit_file multi_edit notebook_edit replace replace_in_file replace_file_content '
    + 'multi_replace_file_content str_replace str_replace_editor apply_patch patch file_change move move_file rename_file',
  folder: 'create_directory create_dir make_directory mkdir new_directory',
  delete: 'delete delete_file remove_file',
  run: 'bash shell powershell terminal exec exec_command run run_command run_shell_command command_execution '
    + 'local_shell local_shell_call unified_exec start',
  wait: 'wait sleep status bash_output command_status write_stdin wait_tool_call',
  stop: 'kill kill_shell kill_bash cancel_tool_call',
  script: 'run_tool_script',
  search: 'grep grep_search glob search search_files search_file_content find find_by_name file_search '
    + 'codebase_search',
  look: 'ls list list_dir list_directory dir_tree directory_tree',
  web: 'web_search search_web google_web_search',
  page: 'web_fetch fetch read_url_content open_url browser_open browser_navigate',
  todo: 'todo todo_write todo_read update_plan',
  ask: 'question ask_user ask_question ask_user_question request_user_input human_step',
  helper: 'subflow task agent spawn_agent',
  workflow: 'run_workflow workflow',
  team: 'team_start',
  tools: 'search_tools tool_search register_tools list_mcp_servers list_mcp_server_tools list_mcp_resources '
    + 'discover_capabilities',
};

const kinds = new Map(Object.entries(toolsOfKind).flatMap(([kind, names]) =>
  names.split(' ').map(name => [name, kind as Kind] as const)));

/** Words other apps also use for something else: they count only with the app they are known from. */
const homes: Partial<Record<Kind, RegExp>> = {
  run: /bash|shell|terminal|command/,
  wait: /bash|shell|terminal|command/,
  stop: /bash|shell|terminal|command/,
  read: /file|git|bash|flujo/,
  write: /file|git|bash|flujo/,
  change: /file|git|bash|flujo/,
  folder: /file|git|bash|flujo/,
  delete: /file|git|bash|flujo/,
  look: /file|git|bash|flujo/,
  helper: /flujo/,
};

function snake(name: string): string {
  return name.replace(/([a-z\d])([A-Z])/g, '$1_$2').replaceAll('-', '_').toLowerCase();
}

/** What an event of a run says about its tool. */
export const factsOf = ({ name, tool, app }: { name: string; tool?: string; app?: string }): Pick<StepFacts, 'toolName' | 'app'> =>
  ({ toolName: tool ?? name, ...(app ? { app } : {}) });

/**
 * `mcp__files__read_file` and `files__read_file` are the tool `read_file` of the app `files`, and so was
 * `_-_-_files_-_-_read_file`. `mcp_read_file_1w1ocya` is the name an AI over a key gets for it: it does not say the app.
 */
export function toolAndAppOf({ toolName, app }: StepFacts): { tool: string; app?: string } {
  const invented = app ? null : /^mcp_(?!_)(.+)_[\da-z]{1,7}$/.exec(toolName);
  if (invented) return { tool: invented[1] };
  const parts = toolName.replace(/^mcp__/, '').replace(/^_-_-_(.+)_-_-_(.+)$/, '$1__$2').split('__');
  if (parts.length === 1) return { tool: toolName, app };
  return { tool: parts.at(-1)!, app: app ?? parts.at(-2) };
}

export type Arguments = ReadonlyMap<string, string>;

function wordsOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return undefined;
  return /^-(l?c|Command)$/.test(value[1] ?? '') ? value[2] : value.join(' ');
}

/** The texts among the arguments, also when the end of the JSON is missing. */
export function argumentsOf(json: string | undefined): Arguments {
  const found = new Map<string, string>();
  if (!json) return found;
  if (!json.trimStart().startsWith('{')) return found.set('input', json);
  const add = (name: string, value: unknown) => {
    const words = wordsOf(value);
    if (words !== undefined && !found.has(snake(name))) found.set(snake(name), words);
    if (name === 'paths' && Array.isArray(value) && value.length === 1) add('path', value[0]);
  };
  try {
    Object.entries(JSON.parse(json) as object).forEach(([name, value]) => add(name, value));
  } catch {
    for (const [, name, value] of json.matchAll(/"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)/g)) {
      add(name, value.replace(/\\(.)/g, (_, sign: string) => ('nrt'.includes(sign) ? ' ' : sign)));
    }
  }
  return found;
}

export function first(given: Arguments, ...names: string[]): string | undefined {
  return names.map(name => given.get(name)).find(value => value !== undefined);
}

function wholePath(path: string, folder: string | undefined): string {
  const plain = path.replaceAll('\\', '/').replace(/^file:\/+(?=[A-Za-z]:|\/)/, '');
  const base = folder?.replaceAll('\\', '/').replace(/\/+$/, '');
  if (base && plain.toLowerCase().startsWith(`${base.toLowerCase()}/`)) return plain.slice(base.length + 1);
  return plain.replace(/^\.\//, '');
}

/** As the person knows the file: inside the folder of the chat by its path, elsewhere by its name. */
function shortPath(path: string, folder: string | undefined): string {
  const whole = wholePath(path, folder);
  const isAbsolute = /^([A-Za-z]:|\/|[a-z][a-z\d+.-]*:\/\/)/.test(whole);
  return isAbsolute ? whole.split('/').filter(Boolean).at(-1) ?? whole : whole;
}

function shortCommand(command: string): string | undefined {
  const line = command.split('\n').map(part => part.trim()).find(part => part && !part.startsWith('#'));
  const said = line?.replace(/^(?:(?:cd|export|set|source)\s+[^;&]*(?:&&|;)\s*)+/, '').trim();
  return said || line;
}

function shortAddress(address: string): string {
  try {
    const { host, pathname } = new URL(address);
    return host ? `${host}${pathname.replace(/\/$/, '')}` : address;
  } catch {
    return address;
  }
}

interface Words {
  path(path: string, folder: string | undefined): string;
  command(command: string): string | undefined;
  address(address: string): string;
}

const short: Words = { path: shortPath, command: shortCommand, address: shortAddress };
const whole: Words = { path: wholePath, command: command => command, address: address => address };

/** The name of a tool or of what it gets, as words. */
export function plain(name: string): string {
  return snake(name).replaceAll('_', ' ').trim();
}

const forwarders = new Set(['call_mcp_tool', 'call_tool']);

/** The fields of an object by names all programs share: `newText`, `new_text` and `NewText` are one. */
export function fieldsOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([name, field]) => [snake(name), field]));
}

function forwarded(facts: StepFacts): StepFacts | undefined {
  if (!forwarders.has(snake(toolAndAppOf(facts).tool))) return undefined;
  const given = argumentsOf(facts.arguments);
  const toolName = first(given, 'tool', 'tool_name', 'name');
  if (!toolName || forwarders.has(snake(toolName))) return undefined;
  let inner: string | undefined;
  try {
    const { args, arguments: named, input } = fieldsOf(JSON.parse(facts.arguments!));
    const handed = args ?? named ?? input;
    inner = typeof handed === 'string' ? handed : JSON.stringify(handed);
  } catch {
    inner = facts.arguments;
  }
  return { ...facts, toolName, arguments: inner, app: first(given, 'server', 'server_name'), appShownAs: undefined };
}

/** The call itself, where the AI made it through a tool that passes calls on. */
export const innerCall = (facts: StepFacts): StepFacts => forwarded(facts) ?? facts;

function withTarget(
  target: string | undefined,
  named: StepSentence['key'],
  unnamed: StepSentence['key'],
  value = 'target',
): StepSentence {
  return target ? { key: named, values: { [value]: target } } : { key: unnamed };
}

function sentenceOf(outer: StepFacts, folder: string | undefined, words: Words): StepSentence {
  const facts = innerCall(outer);
  const { tool, app } = toolAndAppOf(facts);
  const name = snake(tool);
  const given = argumentsOf(facts.arguments);

  if (name === 'context_summary') return { key: 'chat.step.summarized' };
  if (name.startsWith(HANDOFF_TOOL_PREFIX)) {
    return withTarget(
      facts.goesTo ?? ownStepName(plain(name.slice(HANDOFF_TOOL_PREFIX.length))), 'chat.step.wentOn', 'chat.step.wentOnNext', 'step',
    );
  }
  if (name.startsWith(SUBFLOW_TOOL_PREFIX) || name.startsWith('start_subflow_')) {
    const helper = facts.helperName ?? plain(name.replace(/^(call|start)_subflow_/, ''));
    return { key: 'chat.step.askedNamedHelper', values: { helper } };
  }

  const known = kinds.get(name);
  const kind = known && app && homes[known] && !homes[known].test(app.toLowerCase()) ? undefined : known;
  const pathGiven = first(
    given, 'path', 'file_path', 'absolute_path', 'target_file', 'notebook_path', 'file', 'uri', 'source',
    'directory_path', 'directory', 'dir_path',
  );
  const path = pathGiven && words.path(pathGiven, folder);
  const query = first(given, 'query', 'pattern', 'content', 'name_pattern', 'search_text', 'q');

  switch (kind) {
    case 'read':
      return withTarget(path, 'chat.step.read', 'chat.step.readFiles');
    case 'write':
      return withTarget(path, 'chat.step.wrote', 'chat.step.changedFiles');
    case 'change': {
      const patch = first(given, 'patch', 'input');
      const patched = [...(patch?.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm) ?? [])];
      return patched.length === 1
        ? { key: 'chat.step.changed', values: { target: words.path(patched[0][1].trim(), folder) } }
        : withTarget(path, 'chat.step.changed', 'chat.step.changedFiles');
    }
    case 'folder':
      return withTarget(path, 'chat.step.createdFolder', 'chat.step.createdFolders');
    case 'delete':
      return withTarget(path, 'chat.step.deleted', 'chat.step.deletedFiles');
    case 'run': {
      const command = first(given, 'command', 'cmd', 'command_line', 'script', 'input');
      return withTarget(command && words.command(command), 'chat.step.ran', 'chat.step.ranCommand', 'command');
    }
    case 'wait':
      return { key: 'chat.step.waited' };
    case 'stop':
      return { key: 'chat.step.stopped' };
    case 'script':
      return { key: 'chat.step.ranScript' };
    case 'search':
      return withTarget(query, 'chat.step.searched', 'chat.step.searchedFiles', 'query');
    case 'look':
      return withTarget(path, 'chat.step.looked', 'chat.step.lookedAround');
    case 'web':
      return withTarget(query, 'chat.step.searchedWebFor', 'chat.step.searchedWeb', 'query');
    case 'page': {
      const address = first(given, 'url', 'uri', 'address');
      return withTarget(address && words.address(address), 'chat.step.opened', 'chat.step.openedPage');
    }
    case 'todo':
      return { key: 'chat.step.todo' };
    case 'ask':
      return { key: 'chat.step.askedYou' };
    case 'helper':
      return withTarget(
        facts.helperName ?? first(given, 'description', 'agent_name', 'subagent_type', 'name'),
        'chat.step.askedNamedHelper', 'chat.step.askedHelper', 'helper',
      );
    case 'workflow':
      return { key: 'chat.step.ranWorkflow' };
    case 'team':
      return { key: 'chat.step.startedTeam' };
    case 'tools':
      return { key: 'chat.step.lookedForTools' };
    default:
      if (/browser|playwright|chrome/.test(`${app ?? ''} ${name}`.toLowerCase())) return { key: 'chat.step.usedBrowser' };
      return app
        ? { key: 'chat.step.usedInApp', values: { tool: plain(tool), app: facts.appShownAs ?? app } }
        : tool === facts.toolName ? { key: 'chat.step.usedTool' } : { key: 'chat.step.used', values: { tool: plain(tool) } };
  }
}

/**
 * The plain sentence of one step of the work, whoever did it: Claude, Codex, Antigravity and FLUJO's own tools name
 * their tools differently. The talk, the list and the details all say it with this sentence.
 */
export const stepLineOf = (facts: StepFacts, folder?: string): StepSentence => sentenceOf(facts, folder, short);

/** The same sentence with all of the path, the command or the address: two files can have the same name. */
export const wholeStepLineOf = (facts: StepFacts, folder?: string): StepSentence => sentenceOf(facts, folder, whole);
