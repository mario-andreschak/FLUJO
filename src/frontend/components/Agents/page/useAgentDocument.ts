import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { flowService } from '@/frontend/services/flow';
import { mayNow, useMay } from '@/frontend/access/rights';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { AgentDocument, AgentGone, AgentRefused, type SaveEdit } from './agentDocument';
import { RequestError } from '@/frontend/utils/request';

/** Agents with something that is not saved yet stay here, also when their page is left. */
const documents = new Map<string, AgentDocument>();
const pagesOpen = new Map<string, number>();

const keyOf = (workspace: string, id: string) => JSON.stringify([workspace, id]);

function forgetWhenLeft(key: string, document: AgentDocument): void {
  if (!pagesOpen.get(key) && documents.get(key) === document && document.getState().saving === 'saved') documents.delete(key);
}

const saveIn = (workspace: string): SaveEdit => async (base, mine, keepsVersion) => {
  try {
    return await flowService.saveChanges(base, mine, { workspace, keepsVersion });
  } catch (error) {
    if (error instanceof RequestError && error.status === 404) throw new AgentGone(error.message);
    if (error instanceof RequestError && [400, 403].includes(error.status)) throw new AgentRefused(error);
    throw error;
  }
};

async function openDocument(workspace: string, id: string): Promise<AgentDocument | null> {
  const key = keyOf(workspace, id);
  const agent = await flowService.readFlow(id, workspace);
  const known = documents.get(key);
  if (known) {
    if (agent) known.learn(agent);
    else known.wasDeleted();
    return known;
  }
  if (!agent) return null;
  const made = new AgentDocument(agent, saveIn(workspace), () => mayNow('edit'));
  documents.set(key, made);
  return made;
}

export type OpenedAgent = 'loading' | 'missing' | 'failed' | AgentDocument;

/** Opens an agent to work on it and keeps it in step with what others save. The second value opens it again. */
export function useOpenedAgent(id: string): [OpenedAgent, () => void] {
  const [workspace] = useState(getSelectedWorkspace);
  const [opened, setOpened] = useState<OpenedAgent>('loading');

  const open = useCallback(() => openDocument(workspace, id).then(
    document => setOpened(document ?? 'missing'),
    () => {
      setOpened(current => current instanceof AgentDocument ? current : 'failed');
      return false;
    },
  ), [workspace, id]);
  useUpToDate(['agents'], open, { of: open });

  useEffect(() => {
    const key = keyOf(workspace, id);
    pagesOpen.set(key, (pagesOpen.get(key) ?? 0) + 1);
    return () => {
      pagesOpen.set(key, pagesOpen.get(key)! - 1);
      const document = documents.get(key);
      if (!document) return;
      forgetWhenLeft(key, document);
      void document.flush().then(() => forgetWhenLeft(key, document));
    };
  }, [workspace, id]);

  return [opened, () => void open()];
}

export function useAgentState(document: AgentDocument) {
  const mayEdit = useMay('edit');
  useEffect(() => {
    if (mayEdit) void document.flush();
  }, [document, mayEdit]);
  useEffect(() => {
    const save = () => void document.flush();
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [document]);
  return useSyncExternalStore(document.subscribe, document.getState, document.getState);
}
