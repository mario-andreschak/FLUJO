/**
 * The organizing marks of a saved flow that the Agents page changes on its own
 * (#1555): the star and the folder. `folder: null` (or an empty name) moves the
 * flow out of every folder. Only the fields present are changed.
 */
export interface FlowLabelsChange {
  favorite?: boolean;
  folder?: string | null;
}

export function parseFlowLabelsChange(body: unknown): FlowLabelsChange | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const { favorite, folder, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (favorite === undefined && folder === undefined) return null;
  if (favorite !== undefined && typeof favorite !== 'boolean') return null;
  if (folder !== undefined && folder !== null && typeof folder !== 'string') return null;
  return {
    ...(favorite === undefined ? {} : { favorite }),
    ...(folder === undefined ? {} : { folder }),
  };
}
