import {
  parseMcpSkillUri,
  type McpSkillApproval,
  type McpSkillDigest,
  validateMcpSkillDigest,
} from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { loadItem, runInWriteChain, saveItem } from '@/utils/storage/backend';
import { getCurrentWorkspace } from '@/utils/workspace';

const APPROVAL_TTL_MS = 8 * 60 * 60 * 1000;

export interface McpSkillApprovalRequest {
  conversationId: string;
  serverName: string;
  skillUri: string;
  manifestDigest: McpSkillDigest;
}

function normalizedRequest(request: McpSkillApprovalRequest): McpSkillApprovalRequest {
  const conversationId = request.conversationId.trim();
  const serverName = request.serverName.trim();
  if (!conversationId || conversationId.length > 512) {
    throw new Error('A valid conversation ID is required to approve an MCP Skill.');
  }
  if (!serverName || serverName.length > 512) {
    throw new Error('A valid MCP server name is required to approve a Skill.');
  }
  return {
    conversationId,
    serverName,
    skillUri: parseMcpSkillUri(request.skillUri).normalizedUri,
    manifestDigest: validateMcpSkillDigest(request.manifestDigest),
  };
}

const isSameSkill = (a: McpSkillApprovalRequest, b: McpSkillApprovalRequest) =>
  a.conversationId === b.conversationId && a.serverName === b.serverName && a.skillUri === b.skillUri;

const readApprovals = () => loadItem<McpSkillApproval[]>(StorageKey.MCP_SKILL_APPROVALS, []);

const changeApprovals = (change: (approvals: McpSkillApproval[]) => McpSkillApproval[]) =>
  runInWriteChain('mcp-skill-approvals', async () => saveItem(StorageKey.MCP_SKILL_APPROVALS, change(await readApprovals())));

/** Saved, so that a restart of FLUJO does not ask again. */
export async function approveMcpSkill(
  request: McpSkillApprovalRequest,
  now = Date.now(),
): Promise<McpSkillApproval> {
  const approval: McpSkillApproval = {
    workspace: getCurrentWorkspace(),
    ...normalizedRequest(request),
    approvedAt: now,
    expiresAt: now + APPROVAL_TTL_MS,
  };
  await changeApprovals((approvals) => [...approvals.filter((given) => given.expiresAt > now && !isSameSkill(given, approval)), approval]);
  return approval;
}

export async function renameAppInSkillApprovals(from: string, to: string): Promise<void> {
  if (!(await readApprovals()).some(({ serverName }) => serverName === from)) return;
  await changeApprovals((approvals) => approvals.map((given) => given.serverName === from ? { ...given, serverName: to } : given));
}

export async function getApprovedMcpSkill(
  request: McpSkillApprovalRequest,
  now = Date.now(),
): Promise<McpSkillApproval | undefined> {
  const wanted = normalizedRequest(request);
  return (await readApprovals()).find((given) =>
    given.expiresAt > now && isSameSkill(given, wanted) && given.manifestDigest === wanted.manifestDigest);
}
