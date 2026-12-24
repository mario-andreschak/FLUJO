import { spawn } from 'child_process';
import { createLogger } from '@/utils/logger';
import { buildRepoCommand } from '@/utils/git/validation';
import { killProcessTree } from '@/utils/process/killProcessTree';

const log = createLogger('utils/mcp/directExecution');

export type CommandExecutionOptions = {
  savePath: string;
  command: string;
  args?: string[];
  env?: Record<string, string | { value: string; metadata?: { isSecret?: boolean; [key: string]: unknown } }>;
  actionName: string;
  requestId: string;
  timeout?: number;
};

export type CommandExecutionResult = {
  success: boolean;
  commandOutput?: string;
  error?: string;
};

export async function executeCommand({
  savePath,
  command,
  args,
  env,
  actionName,
  requestId,
  timeout,
}: CommandExecutionOptions): Promise<CommandExecutionResult> {
  if (!savePath) {
    log.error(`Missing path for command execution [${requestId}]`);
    return { success: false, error: 'Missing path for command execution' };
  }

  const finalCommand = buildRepoCommand(command || '', args);
  const commandEnvironment = Object.fromEntries(Object.entries(env ?? {}).map(([key, value]) => [
    key,
    value && typeof value === 'object' && 'value' in value ? value.value : value,
  ]));

  try {
    return await new Promise<CommandExecutionResult>((resolve) => {
      const child = spawn(finalCommand, {
        cwd: savePath,
        shell: true,
        env: { ...process.env, ...commandEnvironment },
        detached: process.platform !== 'win32',
      });
      let commandOutput = '';
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: CommandExecutionResult) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve(result);
      };
      child.stdout?.on('data', (data: Buffer) => { commandOutput += data.toString(); });
      child.stderr?.on('data', (data: Buffer) => { commandOutput += data.toString(); });
      child.on('error', (error: Error) => {
        log.error(`[${actionName}] command failed to start [${requestId}]`, error);
        finish({ success: false, error: error.message, commandOutput });
      });
      child.on('close', (code: number | null) => {
        finish({
          success: code === 0,
          commandOutput: commandOutput || (code === 0 ? undefined : `Command failed: ${finalCommand}`),
        });
      });
      if (timeout) {
        timer = setTimeout(() => {
          killProcessTree(child);
          finish({
            success: false,
            commandOutput: commandOutput + 'Command timed out. This is expected for servers that run continuously.',
          });
        }, timeout);
        timer.unref?.();
      }
    });
  } catch (error) {
    log.error(`Error executing command [${requestId}]`, error);
    return {
      success: false,
      error: `Failed to execute command: ${error instanceof Error ? error.message : 'Unknown error'}`,
    };
  }
}
