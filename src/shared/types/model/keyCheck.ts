/** Services that say whether they know a key without using an AI. */
export const KEY_SERVICES = ['anthropic', 'openai', 'openrouter', 'requesty', 'gemini'] as const;
export type KeyService = (typeof KEY_SERVICES)[number];

export const isKeyService = (service: unknown): service is KeyService => (KEY_SERVICES as readonly unknown[]).includes(service);

/** POST /api/model/key with `{ service, apiKey }`. */
export interface KeyCheck {
  /** The service answered that it does not know this key. */
  isRefused: boolean;
  /** The technical names of the AIs this key can use. Empty when the service names none or cannot be reached now. */
  ais: string[];
}
