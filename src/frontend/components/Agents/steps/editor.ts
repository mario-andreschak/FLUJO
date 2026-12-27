import { createContext, useContext } from 'react';
import type { AtWork } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/mapEditing';
import type { AgentRow } from '@/shared/types/agents';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { changeStep, withValues } from './stepEdits';

export interface AgentEditor {
  agent: Flow;
  /** Changes with the same `group` that follow each other are undone together. */
  change: (edit: (agent: Flow) => Flow, group?: string) => void;
  /** Changes what somebody may want back, such as something taken out: says what happened, offers Undo, and keeps a version. False when nothing is different. */
  changeWithUndo: (edit: (agent: Flow) => Flow, name: string, says?: string) => boolean;
  /** Says at the top of the page what did not work, also after this agent was left. */
  tellFailure: (text: string, reason: string) => void;
  /** Missing until they are read. */
  models?: Model[];
  apps?: MCPServerConfig[];
  agents?: AgentRow[];
  /** Shows a step, or an app, file or helper of a step. */
  open: (id: string | undefined) => void;
  /** The step that was just added and is still open. What it lacks is not said before it was left. */
  justAdded?: string;
  openAgent: (id: string) => void;
  connectAi: () => void;
  /** Begins a chat with this agent beside its steps: from this step on, or only with this step. */
  tryStep?: (id: string, alone: boolean) => void;
  atWork?: AtWork;
  /** Saves what was changed a moment ago, for what reads the saved agent. */
  save: () => Promise<void>;
}

export const AgentEditorContext = createContext<AgentEditor | null>(null);

export function useAgentEditor(): AgentEditor {
  const editor = useContext(AgentEditorContext);
  if (!editor) throw new Error('A step is only shown on the page of its agent.');
  return editor;
}

/** The values of a step and how to change them. What is set to `undefined` is what FLUJO does anyway. */
export function useStep(step: FlowNode) {
  const { change } = useAgentEditor();
  const values: Record<string, unknown> = step.data.properties ?? {};
  const changeData = (edit: (data: FlowNode['data']) => FlowNode['data'], field?: string) =>
    change(agent => changeStep(agent, step.id, edit), field && `${step.id}:${field}`);
  const set = (next: Record<string, unknown>) => changeData(data => withValues(data, next), Object.keys(next).join());
  return { values, set, changeData };
}

/** The same without the keys that say nothing. */
export function withoutEmpty<Value extends object>(value: Value): Value {
  const kept = { ...value };
  for (const key of Object.keys(kept) as (keyof Value)[]) if (kept[key] === undefined) delete kept[key];
  return kept;
}

export const appLabel = (app: Pick<MCPServerConfig, 'name' | 'shownName'>) => app.shownName || app.name;
