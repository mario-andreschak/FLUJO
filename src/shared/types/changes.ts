/**
 * What `GET /api/changes` says to an open window: which part of the workspace is different now.
 * The window then reads that part again; the words never carry the content itself.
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

export interface ChangeHello {
  /** A `ping` comes this often (ms), so a connection that broke without a sign is noticed. */
  pingEvery: number;
  /** For how long (ms) each part has certainly been the same. */
  sameFor: Record<ChangeTopic, number>;
}

export interface ChangedWord {
  topics: ChangeTopic[];
}
