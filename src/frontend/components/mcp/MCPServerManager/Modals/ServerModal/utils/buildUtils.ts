import { MessageState } from '../types';
import { translate, type Translator } from '@/frontend/i18n';
import { readNdjsonStream } from '@/frontend/utils/ndjsonReader';

const englishTranslator: Translator = (key, values) => translate('en', key, values);

export interface CommandResult {
  success: boolean;
  message: MessageState;
  output: string;
  /** The person cancelled it, which also ended the command. */
  cancelled?: boolean;
}

/**
 * Runs one of the git route's commands (`install` / `build`, #65), handing each piece of its output to `onOutput` as
 * it arrives. Aborting `signal` ends the command on the server.
 */
async function runGitCommand(
  body: Record<string, unknown>,
  words: { done: string; failed: string; noOutput: string },
  onOutput: (chunk: string) => void,
  t: Translator,
  signal: AbortSignal | undefined,
): Promise<CommandResult> {
  let result: { success: boolean; output: string } | undefined;
  try {
    const response = await fetch('/api/git', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (response.ok) {
      await readNdjsonStream(response, (event) => {
        if (event.type === 'stdout' || event.type === 'stderr') onOutput(event.data);
        else if (event.type === 'result') result = { success: event.success, output: event.commandOutput ?? '' };
      });
    }
  } catch (error) {
    if (!signal?.aborted) console.error('Error running a git command:', error);
  }
  if (signal?.aborted) {
    const text = t('mcp.build.cancelled');
    return { success: false, cancelled: true, message: { type: 'warning', text }, output: text };
  }
  return {
    success: result?.success ?? false,
    message: result?.success ? { type: 'success', text: words.done } : { type: 'error', text: words.failed },
    output: result ? result.output || words.noOutput : words.failed,
  };
}

export const installDependencies = (
  serverPath: string,
  installCommand: string,
  onOutput: (chunk: string) => void = () => undefined,
  t: Translator = englishTranslator,
  signal?: AbortSignal,
): Promise<CommandResult> => runGitCommand(
  { action: 'install', savePath: serverPath, installCommand },
  { done: t('mcp.build.installReady'), failed: t('mcp.build.installContinue'), noOutput: t('mcp.build.noInstallOutput') },
  onOutput, t, signal,
);

export const buildServer = (
  serverPath: string,
  buildCommand: string,
  onOutput: (chunk: string) => void = () => undefined,
  t: Translator = englishTranslator,
  signal?: AbortSignal,
): Promise<CommandResult> => runGitCommand(
  { action: 'build', savePath: serverPath, buildCommand },
  { done: t('mcp.build.serverBuilt'), failed: t('mcp.build.serverFailed'), noOutput: t('mcp.build.noBuildOutput') },
  onOutput, t, signal,
);
