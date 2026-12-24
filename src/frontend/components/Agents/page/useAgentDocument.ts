import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { AnswerError, flowService } from '@/frontend/services/flow';
import { useInterval } from '@/frontend/hooks/timing';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { AgentDocument, AgentGone, AgentRefused, type SaveEdit } from './agentDocument';

/** What others change appears after this time at the latest. */
const REFRESH_MS = 5_000;

/** Agents with something that is not saved yet stay here, also when their page is left. */
const documents = new Map<string, AgentDocument>();

const keyOf = (workspace: string, id: string) => JSON.stringify([workspace, id]);

const saveIn = (workspace: string): SaveEdit => async (base, mine) => {
  try {
    return await flowService.saveChanges(base, mine, workspace);
  } catch (error) {
    if (error instanceof AnswerError && error.status === 404) throw new AgentGone(error.message);
    if (error instanceof AnswerError && [400, 403].includes(error.status)) throw new AgentRefused(error.message);
    throw error;
  }
};

async function openDocument(workspace: string, id: string): Promise<AgentDocument | null> {
  const key = keyOf(workspace, id);
  const agent = await flowService.readFlow(id, workspace);
  const known = documents.get(key);
  if (known) {
    if (agent) known.learn(agent);
    return known;
  }
  if (!agent) return null;
  const made = new AgentDocument(agent, saveIn(workspace));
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
    () => setOpened(current => current instanceof AgentDocument ? current : 'failed'),
  ), [workspace, id]);

  useEffect(() => {
    void open();
    const key = keyOf(workspace, id);
    return () => {
      const document = documents.get(key);
      void document?.flush().then(() => {
        if (document.getState().saving === 'saved') documents.delete(key);
      });
    };
  }, [open, workspace, id]);

  const refresh = () => {
    if (window.document.hidden) return;
    if (!(opened instanceof AgentDocument)) {
      if (opened === 'failed') void open();
      return;
    }
    void flowService.readFlow(id, workspace).then(agent => {
      if (agent) opened.learn(agent);
      else opened.wasDeleted();
    }).catch(() => undefined);
  };
  useInterval(refresh, REFRESH_MS);
  return [opened, () => void open()];
}

export function useAgentState(document: AgentDocument) {
  useEffect(() => {
    const save = () => void document.flush();
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, [document]);
  return useSyncExternalStore(document.subscribe, document.getState, document.getState);
}
