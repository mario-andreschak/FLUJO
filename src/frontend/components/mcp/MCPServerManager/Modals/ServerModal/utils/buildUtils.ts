import { MessageState } from '../types';
import { translate, type Translator } from '@/frontend/i18n';
import { readNdjsonStream } from '@/frontend/utils/ndjsonReader';

const englishTranslator: Translator = (key, values) => translate('en', key, values);

/**
 * Drive one of the git route's streaming actions (`installStream` / `buildStream`, #65),
 * forwarding each stdout/stderr chunk to `onOutput` as it arrives and resolving with the
 * final result.
 *
 * Returns `null` when the stream is unavailable or could not be read.
 */
async function streamGitCommand(
  body: Record<string, unknown>,
  onOutput: (chunk: string) => void
): Promise<{ success: boolean; output: string } | null> {
  try {
    const response = await fetch('/api/git', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok || !response.body) {
      return null;
    }

    let result: { success: boolean; output: string } | null = null;
    await readNdjsonStream(response, (event) => {
      if (event.type === 'stdout' || event.type === 'stderr') {
        onOutput(event.data);
      } else if (event.type === 'result') {
        result = { success: event.success, output: event.commandOutput ?? '' };
      }
    });

    return result;
  } catch (error) {
    console.error('Error streaming git command:', error);
    return null;
  }
}

export const installDependencies = async (
  serverPath: string,
  installCommand: string,
  onOutput: (chunk: string) => void = () => undefined,
  t: Translator = englishTranslator
): Promise<{
  success: boolean;
  message: MessageState;
  output?: string;
}> => {
  const streamed = await streamGitCommand(
    { action: 'installStream', savePath: serverPath, installCommand },
    onOutput
  );
  if (!streamed) {
    return {
      success: false,
      message: { type: 'error', text: t('mcp.local.messages.installFailed') },
      output: t('mcp.local.messages.installFailed'),
    };
  }
  return {
    success: streamed.success,
    message: streamed.success
      ? { type: 'success', text: t('mcp.build.installReady') }
      : { type: 'error', text: t('mcp.build.installContinue') },
    output: streamed.output || t('mcp.build.noInstallOutput'),
  };
};

export const buildServer = async (
  serverPath: string,
  buildCommand: string,
  onOutput: (chunk: string) => void = () => undefined,
  t: Translator = englishTranslator
): Promise<{
  success: boolean;
  message: MessageState;
  output?: string;
}> => {
  const streamed = await streamGitCommand(
    { action: 'buildStream', savePath: serverPath, buildCommand },
    onOutput
  );
  if (!streamed) {
    return {
      success: false,
      message: { type: 'error', text: t('mcp.build.serverFailed') },
      output: t('mcp.build.serverFailed'),
    };
  }
  return {
    success: streamed.success,
    message: streamed.success
      ? { type: 'success', text: t('mcp.build.serverBuilt') }
      : { type: 'error', text: t('mcp.build.serverFailed') },
    output: streamed.output || t('mcp.build.noBuildOutput'),
  };
};
