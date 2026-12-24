import { chatMessageRows } from '@/frontend/i18n/catalogs/chat';
import type { TalkTranslator } from './types';

export interface ToolCallLike {
  name?: string;
  arguments?: string | Record<string, unknown>;
  function?: {
    name?: string;
    arguments?: string | Record<string, unknown>;
  };
}

const english: TalkTranslator = (key, values = {}) => {
  const row = chatMessageRows[key as keyof typeof chatMessageRows];
  const template = row?.[0] ?? key;
  return Object.entries(values).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    template,
  );
};

function recordOf(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return { command: value };
  }
}

function textAt(record: Record<string, unknown>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = record[name];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

function plainName(name: string): string {
  const mcpParts = name.split('__').filter(Boolean);
  const unwrapped = mcpParts.length > 1 ? mcpParts.at(-1)! : name;
  return unwrapped
    .replace(/^functions./, '')
    .replace(/^tools./, '')
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

function friendlyName(name: string): string {
  return plainName(name).replaceAll('_', ' ').replaceAll('-', ' ').replace(/\s+/g, ' ').trim();
}

function patchTarget(args: Record<string, unknown>): string | undefined {
  const patch = textAt(args, ['patch', 'input']);
  if (!patch) return undefined;
  return /(?:Update|Add|Delete) File:\s*([^\r\n]+)/.exec(patch)?.[1]?.trim();
}

function nestedTool(
  args: Record<string, unknown>,
): { name: string; arguments?: string | Record<string, unknown> } | undefined {
  const tool = textAt(args, ['tool', 'toolName', 'name']);
  if (!tool) return undefined;
  const nested = args.args ?? args.arguments ?? args.input;
  return {
    name: tool,
    arguments: typeof nested === 'string' || (nested && typeof nested === 'object')
      ? nested as string | Record<string, unknown>
      : undefined,
  };
}

export function stepLineOf(
  toolCall: ToolCallLike,
  translate: TalkTranslator = english,
): string {
  const rawName = toolCall.function?.name ?? toolCall.name ?? '';
  const rawArguments = toolCall.function?.arguments ?? toolCall.arguments;
  const name = plainName(rawName);
  const args = recordOf(rawArguments);

  if (['call_mcp_tool', 'mcp_call_mcp_tool_1d34zfz', 'calltool'].includes(name)) {
    const nested = nestedTool(args);
    if (nested) return stepLineOf(nested, translate);
  }

  const target = textAt(args, [
    'path',
    'file_path',
    'filePath',
    'uri',
    'url',
    'source',
    'target',
    'directory',
    'cwd',
  ]);
  const query = textAt(args, ['content', 'pattern', 'query', 'search_text', 'text']);
  const command = textAt(args, ['command', 'cmd', 'script']);

  if (
    /^(read|read_file|read_text_file|read_multiple_files|read_resource|read_mcp_resource|get_file_info|view_file|view_image)$/.test(name)
    || name.startsWith('read_')
  ) {
    return target
      ? translate('chat.talk.step.read', { target })
      : translate('chat.talk.step.readFiles');
  }

  if (
    /^(write|write_file|edit|edit_file|replace|replace_in_file|notebook_edit|create_file|delete|delete_file|move|move_file)$/.test(name)
    || /^(write|edit|create|delete|move)_/.test(name)
  ) {
    return target
      ? translate('chat.talk.step.changed', { target })
      : translate('chat.talk.step.changedFiles');
  }

  if (name === 'apply_patch' || name === 'patch') {
    const patched = patchTarget(args);
    return patched
      ? translate('chat.talk.step.changed', { target: patched })
      : translate('chat.talk.step.changedFiles');
  }

  if (
    /^(exec|exec_command|run|run_command|bash|shell|terminal|start|wait|write_stdin)$/.test(name)
    || name.endsWith('_command')
  ) {
    return command
      ? translate('chat.talk.step.ran', { command: command.replace(/\s+/g, ' ').trim() })
      : translate('chat.talk.step.ranCommand');
  }

  if (
    /^(search|search_files|grep|glob|find|find_by_name|list|list_dir|directory_tree|dir_tree|web_search)$/.test(name)
    || /^(search|find|list)_/.test(name)
  ) {
    const searchTarget = target ?? translate('chat.talk.step.theWeb');
    return query
      ? translate('chat.talk.step.searchedFor', { target: searchTarget, query })
      : translate('chat.talk.step.searched', { target: searchTarget });
  }

  if (/^(question|ask|request_user_input)$/.test(name)) {
    return translate('chat.talk.step.asked');
  }

  if (
    /^(spawn_agent|agent|task|subflow|start_subflow|handoff)$/.test(name)
    || name.startsWith('handoff_to_')
    || name.startsWith('start_subflow_')
  ) {
    const helper = textAt(args, ['task_name', 'name', 'label', 'target'])
      ?? name.replace(/^(?:handoff_to_|start_subflow_)/, '');
    return translate('chat.talk.step.startedHelper', {
      helper: friendlyName(helper) || translate('chat.talk.step.helper'),
    });
  }

  if (/^(browser_open|browser_navigate|open_url|web_fetch)$/.test(name)) {
    return target
      ? translate('chat.talk.step.opened', { target })
      : translate('chat.talk.step.openedPage');
  }

  if (/^(todo|manage_task|update_plan)$/.test(name)) {
    return translate('chat.talk.step.updatedTasks');
  }

  if (/^(run_workflow|workflow|execute_flow)$/.test(name)) {
    return translate('chat.talk.step.ranWorkflow');
  }

  return translate('chat.talk.step.used', {
    tool: friendlyName(rawName) || translate('chat.talk.step.tool'),
  });
}
