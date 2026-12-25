import { useCallback } from 'react';
import { useAskFlujoPage } from '@/frontend/contexts/AskFlujoContext';
import { useLater } from '@/frontend/hooks/timing';
import type { AskFlujoUiAction } from '@/frontend/types/askFlujo';
import { highlightAskFlujoElement, setAskFlujoValueAtPath } from '@/frontend/utils/askFlujoActions';
import type { Flow } from '@/shared/types/flow';

const TEXTS = ['name', 'description'] as const;
const CHANGED = 'It is saved; the person can undo it.';
const NOT_THERE = 'That step is no longer part of the agent.';

const highlightStep = (id: string) => highlightAskFlujoElement(
  [...document.querySelectorAll('[data-agent-step]')].find(element => element.getAttribute('data-agent-step') === id) ?? null,
);

/** What Ask FLUJO sees of the agent, and what it can change for the person. */
export function useAskFlujoAgent({ agent, step, change, openStep }: {
  agent: Flow;
  step: string | undefined;
  change: (edit: (agent: Flow) => Flow) => void;
  openStep: (id: string) => void;
}) {
  const later = useLater();

  const handle = useCallback((action: AskFlujoUiAction) => {
    const { kind, id, field, path } = action.target;
    if (kind === 'flow-field') {
      if (!TEXTS.some(text => text === field) || action.type === 'highlight') return { success: false, message: `The agent field "${field}" can only be changed when it is its name or description.` };
      const text = typeof action.value === 'string' ? action.value.trim() : undefined;
      if (text === undefined || (field === 'name' && !text)) return { success: false, message: `The ${field} must be text.` };
      change(current => ({ ...current, [field!]: text }));
      return { success: true, message: `Changed the ${field}. ${CHANGED}` };
    }
    const existing = agent.nodes.find(node => node.id === id);
    if (!existing || (kind !== 'flow-node' && kind !== 'flow-node-field')) return { success: false, message: NOT_THERE };
    if (action.type === 'set_value') {
      if (!path?.startsWith('data.') && !path?.startsWith('/data/')) return { success: false, message: 'Only the advertised fields of a step can be changed.' };
      try {
        const changed = setAskFlujoValueAtPath(existing, path, action.value);
        change(current => ({ ...current, nodes: current.nodes.map(node => (node.id === id ? changed : node)) }));
      } catch (error) {
        return { success: false, message: error instanceof Error ? error.message : 'The field could not be changed.' };
      }
    }
    openStep(existing.id);
    later(() => highlightStep(existing.id), 'frame');
    return { success: true, message: action.type === 'highlight' ? 'Opened the step.' : `Changed the step. ${CHANGED}` };
  }, [agent, change, later, openStep]);

  useAskFlujoPage({
    scopeId: `flow:${agent.id}`,
    pageType: 'flow',
    route: '/flows',
    title: agent.name,
    identifiers: { flowId: agent.id },
    data: { flow: agent, selectedNodeId: step ?? null, saved: true },
    capabilities: {
      highlightTargets: agent.nodes.map(({ id, data }) => ({ kind: 'flow-node', id, label: data.label, nodeType: data.type })),
      editableTargets: [
        ...TEXTS.map(field => ({ kind: 'flow-field', field })),
        ...agent.nodes.flatMap(({ id, data }) => ['data.label', ...Object.keys(data.properties ?? {}).map(key => `data.properties.${key}`)]
          .map(path => ({ kind: 'flow-node-field', id, path }))),
      ],
      notes: ['Every change is saved by itself and can be undone.'],
    },
  }, handle, 100);
}
