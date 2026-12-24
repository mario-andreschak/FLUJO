import type { Flow, FlowNode } from '@/shared/types/flow';

/**
 * How a step that calls another agent keeps the conversation with it: a fresh
 * one on every visit, one per run, or one per session key the caller chooses.
 */
export const SUBFLOW_SESSION_SCOPES = ['per-visit', 'per-run', 'per-key'] as const;
export type SubflowSessionScope = typeof SUBFLOW_SESSION_SCOPES[number];

export function isSubflowSessionScope(value: unknown): value is SubflowSessionScope {
  return SUBFLOW_SESSION_SCOPES.some((scope) => scope === value);
}

/** What every new step that calls another agent is saved with. */
export const NEW_SUBFLOW_PROPERTIES = {
  resultPresentation: 'separate',
  sessionScope: 'per-key',
} as const satisfies { resultPresentation: string; sessionScope: SubflowSessionScope };

/** The agent with `scopeOf(step)` written into every calling step that names no session scope. */
export function withSessionScopes(flow: Flow, scopeOf: (step: FlowNode) => SubflowSessionScope): Flow {
  const names = (node: FlowNode) => node.type !== 'subflow' || node.data?.properties?.sessionScope !== undefined;
  if (flow.nodes.every(names)) return flow;
  return {
    ...flow,
    nodes: flow.nodes.map((node) => names(node) ? node : {
      ...node,
      data: { ...node.data, properties: { ...node.data?.properties, sessionScope: scopeOf(node) } },
    }),
  };
}

/**
 * Steps saved before every new step named its session scope start a fresh
 * conversation on every visit. Writes that down, so nothing that reads a saved
 * agent needs a default of its own.
 */
export function withSavedSessionScopes(flow: Flow): Flow {
  return withSessionScopes(flow, () => 'per-visit');
}

/**
 * The agent as it was saved before 'per-visit' was written down. Both forms are
 * the same agent, so a hash or an immutable copy is always made from this one:
 * what an older FLUJO stored still matches.
 */
export function withoutPerVisitScopes(flow: Flow): Flow {
  const isPerVisit = (node: FlowNode) => node.type === 'subflow' && node.data?.properties?.sessionScope === 'per-visit';
  if (!flow.nodes.some(isPerVisit)) return flow;
  return {
    ...flow,
    nodes: flow.nodes.map((node) => {
      if (!isPerVisit(node)) return node;
      const { sessionScope: _perVisit, ...properties } = node.data.properties!;
      return { ...node, data: { ...node.data, properties } };
    }),
  };
}
