import { mcpService } from '@/frontend/services/mcp';
import type { AppProblem } from '@/frontend/utils/automationText';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';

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

/** How all apps are doing, in one question however many there are. */
export async function readStatuses(): Promise<AppStatuses> {
  const statuses = await mcpService.loadStatuses();
  if (!statuses) throw new Error('How the apps are doing could not be read');
  return statuses;
}

/** Why an app cannot be asked. Nothing when nothing speaks against it. */
export function problemOf({ name, disabled }: App, statuses: AppStatuses | undefined): AppProblem | undefined {
  if (disabled) return 'app-off';
  const status = statuses?.[name]?.status;
  if (status === 'requires_authentication') return 'app-signed-out';
  return status === 'error' || status === 'requires_approval' ? 'app-silent' : undefined;
}
