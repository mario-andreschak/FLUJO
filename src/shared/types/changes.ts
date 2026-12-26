/**
 * What the stream of a window (`GET /v1/chat/stream?changes=`) says about everything but the chats themselves: which
 * part of the workspace is different now. The window then reads that part again; the words never carry the content.
 */
export const CHANGE_TOPICS = [
  'agents', 'allowance', 'automations', 'chats',
  // Cloud machines being made, and what linked machines and provider accounts said last.
  'fleet',
  'goals', 'meetings', 'models', 'personas',
  // How often this computer asks at least, and what was allowed for good.
  'permissions',
  // The phones that get messages from here.
  'phones',
  'projects', 'saving', 'servers', 'teams',
  // Something was counted for the usage page.
  'usage',
  // A newer FLUJO is there, or renewing it goes on.
  'versions',
  // A chat made a step, so files of its project may be different.
  'work',
  'workflows',
] as const;
export type ChangeTopic = (typeof CHANGE_TOPICS)[number];

export type ChangeWord =
  /** The first word: for how long (ms) each part has certainly been the same. */
  | { type: 'unchanged'; data: Record<ChangeTopic, number> }
  | { type: 'changed'; data: { topics: ChangeTopic[] } };
