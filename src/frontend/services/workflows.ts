import type { WorkflowRunView } from '@/shared/types/workflow';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';

/**
 * The chat's Ultracode workflows (#1706): the per-chat switch, the runs with
 * their live card's buttons, and workflows saved as chat commands.
 */

const BASE = '/v1/chat/conversations';

export class WorkflowRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = 'WorkflowRequestError';
  }
}

async function call<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(withWorkspaceUrl(url), {
    cache: 'no-store',
    ...init,
    headers: init.body ? { 'Content-Type': 'application/json', ...(init.headers ?? {}) } : init.headers,
  });
  const text = await response.text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
  if (!response.ok) {
    const message = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
      ? (body as { error: string }).error
      : `Request failed (${response.status})`;
    throw new WorkflowRequestError(message, response.status);
  }
  return body as T;
}

const chat = (conversationId: string) => `${BASE}/${encodeURIComponent(conversationId)}`;

export type WorkflowAction = 'pause' | 'continue' | 'stop' | 'stop-helper' | 'restart-helper';

export const workflowService = {
  async getChatUltracode(conversationId: string): Promise<'on' | 'off'> {
    return (await call<{ mode: 'on' | 'off' }>(`${chat(conversationId)}/ultracode`)).mode;
  },
  async setChatUltracode(conversationId: string, mode: 'on' | 'off'): Promise<'on' | 'off'> {
    return (await call<{ mode: 'on' | 'off' }>(`${chat(conversationId)}/ultracode`, { method: 'PUT', body: JSON.stringify({ mode }) })).mode;
  },
  async listRuns(conversationId: string): Promise<WorkflowRunView[]> {
    return (await call<{ runs: WorkflowRunView[] }>(`${chat(conversationId)}/workflows`)).runs;
  },
  async runCommand(conversationId: string, command: string, args: string): Promise<WorkflowRunView> {
    return (await call<{ run: WorkflowRunView }>(`${chat(conversationId)}/workflows`, { method: 'POST', body: JSON.stringify({ command, args }) })).run;
  },
  async getScript(conversationId: string, runId: string): Promise<string> {
    return (await call<{ script?: string }>(`${chat(conversationId)}/workflows/${encodeURIComponent(runId)}?script=1`)).script ?? '';
  },
  async act(conversationId: string, runId: string, action: WorkflowAction, position?: number): Promise<void> {
    await call(`${chat(conversationId)}/workflows/${encodeURIComponent(runId)}`, {
      method: 'POST', body: JSON.stringify({ action, ...(position !== undefined ? { position } : {}) }),
    });
  },
  async saveCommand(conversationId: string, runId: string, name: string): Promise<{ name: string }> {
    return (await call<{ command: { name: string } }>(`${chat(conversationId)}/workflows/${encodeURIComponent(runId)}`, {
      method: 'POST', body: JSON.stringify({ action: 'save-command', name }),
    })).command;
  },
  async saveAgent(conversationId: string, runId: string, name?: string): Promise<{ flowId: string; name: string }> {
    return call<{ flowId: string; name: string }>(`${chat(conversationId)}/workflows/${encodeURIComponent(runId)}`, {
      method: 'POST', body: JSON.stringify({ action: 'save-agent', ...(name ? { name } : {}) }),
    });
  },
  async listCommands(): Promise<Array<{ name: string; description?: string }>> {
    return (await call<{ commands: Array<{ name: string; description?: string }> }>('/api/workflow-commands')).commands;
  },
};
