/**
 * What the stream of a window (`GET /v1/chat/stream?changes=`) says about everything but the chats themselves: which
 * part of the workspace is different now. The window then reads that part again; the words never carry the content.
 */
export const CHANGE_TOPICS = [
  // FLUJO ends now, and starts again at another port.
  'address',
  'agents', 'allowance', 'automations', 'chats',
  // FLUJO ends now, and starts again only for the computer it runs on.
  'closed',
  // An app started or stopped, its tools were counted, or its installation went on. Its settings are the same.
  'connections',
  // Somebody changed what they keep on the dashboard.
  'dashboard',
  // Cloud machines being made, and what linked machines and provider accounts said last.
  'fleet',
  'goals',
  // The saved keys of the workspace were locked or unlocked.
  'keys',
  'meetings', 'models', 'packages',
  // Who may sign in, the teams and whose workspace is whose.
  'people',
  // How often this computer asks at least, and what was allowed for good.
  'permissions',
  'personas',
  // The phones that get messages from here.
  'phones',
  'projects', 'saving', 'servers', 'teams', 'tickets',
  // Something was counted for the usage page.
  'usage',
  // The shared values, and which of them wait for a yes.
  'values',
  // A newer FLUJO is there, or renewing it goes on.
  'versions',
  // Another website asked to use FLUJO, or was allowed or taken back.
  'websites',
  // A chat made a step, so files of its project may be different.
  'work',
  'workflows',
] as const;
export type ChangeTopic = (typeof CHANGE_TOPICS)[number];

/** The port FLUJO had, and the one it starts again at. */
export interface Moves { from: string; to: string }

export type ChangeWord =
  /** The first word: for how long (ms) each part has certainly been the same. */
  | { type: 'unchanged'; data: Record<ChangeTopic, number> }
  | { type: 'changed'; data: { topics: ChangeTopic[]; moves?: Moves } };
