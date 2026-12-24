import type { Translator } from '@/frontend/i18n/core';
import type { FlowNode, NodeType } from '@/shared/types/flow';

const KINDS = ['process', 'human', 'subflow', 'static', 'signal', 'start', 'finish', 'mcp', 'resource', 'trigger'] as const;
type Kind = typeof KINDS[number];

/** Names FLUJO gave steps nobody has named. They are shown in the words of the person. */
const GIVEN_NAMES = new Set(['', 'Process Node', 'Human step', 'Subflow Node', 'Static Node', 'Signal Node', 'Start Node', 'Finish Node', 'MCP Node', 'Resource Node', 'Trigger Node']);

const kindOf = (type: string): Kind => KINDS.find(kind => kind === type) ?? 'process';

export const kindName = (type: NodeType | string, t: Translator) => t(`agentPage.kind.${kindOf(type)}`);

export function stepName(step: FlowNode, t: Translator): string {
  const label = step.data.label?.trim() ?? '';
  return GIVEN_NAMES.has(label) ? kindName(step.data.type, t) : label;
}

export const hasOwnName = (step: FlowNode) => !GIVEN_NAMES.has(step.data.label?.trim() ?? '');
