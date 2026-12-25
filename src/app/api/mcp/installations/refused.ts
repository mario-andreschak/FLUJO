import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import { McpHostInstallationError } from '@/backend/services/mcp/installerEnvironment';
import { createLogger } from '@/utils/logger';
import { formatErrorResponse } from '@/utils/mcp/utils';
import { json } from '../_helpers';

const log = createLogger('app/api/mcp/installations/refused');

export function installationRefused(error: unknown) {
  if (error instanceof HostAccessRequiredError || error instanceof McpHostInstallationError) {
    return json({ error: error.message, ...('code' in error ? { code: error.code } : {}) }, 403);
  }
  log.error('An app could not be installed', error);
  return json(formatErrorResponse(error), 500);
}
