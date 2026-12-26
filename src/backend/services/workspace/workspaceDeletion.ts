// Deleting a workspace: stop its backups, the chats that are coming in, Persona goals and tool servers, then remove its files.
import { pauseConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { withoutEarlierFiles } from '@/backend/services/earlierFiles/earlierFilesWorker';
import { removeWorkspace, runWithWorkspace } from '@/utils/workspace';
import { stopAndDrainPersonaGoalRuntime } from '@/backend/services/enduringAgents/goalRuntime';
import { stopBackups } from '@/backend/services/backups';
import { mcpService } from '@/backend/services/mcp';
import { pauseInstallations } from '@/backend/services/mcp/appInstallations';
import { stopBringingIn } from '@/backend/services/otherChats';
import { forgetKeyFileCopies } from '@/utils/encryption/keyFileCopies';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/workspace/workspaceDeletion');

/** Permanently delete a non-default workspace and all of its owned data. */
export async function deleteWorkspace(workspace: string): Promise<void> {
  let letSearchAgain: (() => void) | undefined;
  try {
    await runWithWorkspace(workspace, stopBackups);
    await runWithWorkspace(workspace, stopBringingIn);
    await runWithWorkspace(workspace, pauseInstallations);
    await runWithWorkspace(workspace, () => withoutEarlierFiles(() => removeWorkspace(workspace, async () => {
      await stopWorkspaceRuntime();
      letSearchAgain = await pauseConversationSearch();
    })));
    await forgetKeyFileCopies(workspace).catch(error => log.warn(`Copies of the key file of the deleted workspace "${workspace}" are still there`, error));
  } finally { letSearchAgain?.(); }
}

/** Runs inside the workspace being deleted; refuses while a tool server may still hold its files. */
async function stopWorkspaceRuntime(): Promise<void> {
  await stopAndDrainPersonaGoalRuntime();
  const disconnected = await mcpService.disconnectAll('workspace deletion');
  const unconfirmed = new Set(disconnected.failed);
  for (const receipt of disconnected.shutdownReceipts) {
    if (receipt.exitOutcome === 'unknown' || receipt.isolation?.cleanupOutcome === 'unknown') unconfirmed.add(receipt.serverName);
  }
  if (unconfirmed.size > 0) {
    throw new Error(`Cannot delete workspace while ${unconfirmed.size} MCP server(s) remain open.`);
  }
}
