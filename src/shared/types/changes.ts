/**
 * What the stream of a window (`GET /v1/chat/stream?changes=`) says about everything but the chats themselves: which
 * part of the workspace is different now. The window then reads that part again; the words never carry the content.
 */
export const CHANGE_TOPICS = [
  'agents', 'allowance', 'automations', 'chats',
  // Cloud machines being made, and what linked machines and provider accounts said last.
  'fleet',
  'goals', 'meetings', 'models', 'personas', 'projects', 'saving', 'servers', 'teams',
  // A chat made a step, so files of its project may be different.
  'work',
  'workflows',
] as const;
export type ChangeTopic = (typeof CHANGE_TOPICS)[number];

export type ChangeWord =
  /** The first word: for how long (ms) each part has certainly been the same. */
  | { type: 'unchanged'; data: Record<ChangeTopic, number> }
  | { type: 'changed'; data: { topics: ChangeTopic[] } };

/** `only`: nothing about chats, for a page without a chat list. `too`: also changes, on the one stream of the chat page. */
export type FollowedChanges = 'only' | 'too';
