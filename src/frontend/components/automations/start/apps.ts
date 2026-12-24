import { mcpService } from '@/frontend/services/mcp';
import type { AppProblem } from '@/frontend/utils/automationText';

export interface App {
  name: string;
  shownName?: string;
  disabled?: boolean;
}

export async function readApps(): Promise<App[]> {
  const answer: unknown = await mcpService.loadServerConfigs();
  if (!Array.isArray(answer)) throw new Error('The apps could not be read');
  return answer as App[];
}

/** Why an app cannot be asked. `null` when nothing speaks against it. */
export async function problemOf({ name, disabled }: App): Promise<AppProblem | null> {
  if (disabled) return 'app-off';
  const { status } = await mcpService.getServerStatus(name) as { status?: string };
  if (status === 'requires_authentication') return 'app-signed-out';
  return status === 'error' || status === 'requires_approval' ? 'app-silent' : null;
}

export async function problemsOf(apps: readonly App[]): Promise<Map<string, AppProblem | null>> {
  return new Map(await Promise.all(apps.map(async app => [app.name, await problemOf(app).catch(() => null)] as const)));
}
