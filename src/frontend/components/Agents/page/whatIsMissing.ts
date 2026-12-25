import { mcpService } from '@/frontend/services/mcp';
import { modelService } from '@/frontend/services/model';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { validateFlow, type FileAccessMcpSnapshot, type FileAccessMcpUsability, type FlowValidationIssue } from '@/utils/shared/flowValidation';

/** What keeps an agent from working. What could not be read is not called missing. */
export async function checkAgent({ nodes, edges, allowedModels }: Flow, flows: { id: string }[] | undefined): Promise<FlowValidationIssue[]> {
  const [models, configs] = await Promise.all([modelService.tryLoadModels(), mcpService.loadServerConfigs()]);
  const apps: MCPServerConfig[] | undefined = Array.isArray(configs) ? configs : undefined;
  const withFiles = apps?.filter(({ hostPathAccess }) => hostPathAccess) ?? [];
  const used = nodes.filter(({ data }) => data.type === 'mcp').map(({ data }) => String(data.properties?.boundServer ?? ''));
  const toAsk = apps?.filter(({ name, disabled }) => !disabled && (used.includes(name) || withFiles.some(app => app.name === name))) ?? [];
  const serverTools: Record<string, string[]> = {};
  await Promise.all(toAsk.map(async ({ name }) => {
    const answer = await mcpService.listServerTools(name).catch(() => null);
    if (answer && !answer.error && Array.isArray(answer.tools)) serverTools[name] = answer.tools.map((tool: { name: string }) => tool.name);
  }));
  const usability = ({ name, disabled }: MCPServerConfig): FileAccessMcpUsability => disabled ? 'unavailable' : serverTools[name] ? 'usable' : 'unknown';
  const fileAccessMcp: FileAccessMcpSnapshot | undefined = apps && Object.fromEntries(withFiles.map(app => [
    app.name, { configured: true, disabled: Boolean(app.disabled), usability: usability(app), roots: app.roots, rootPath: app.rootPath },
  ]));
  return validateFlow({ nodes, edges, allowedModels }, {
    models: models ?? undefined,
    standInForDeletedModels: true,
    flows,
    servers: apps?.map(({ name, disabled }) => ({ name, status: disabled ? 'disabled' : undefined })),
    serverTools,
    fileAccessMcp,
  }).issues;
}
