/** Secret-free facts about the machine hosting Flujo, never the browser's login. */
export interface AvatarConnectionCandidate {
  id: string;
  kind: 'codex-subscription' | 'claude-subscription' | 'saved-model';
  label: string;
  host: 'flujo-server';
  runtime: 'available' | 'missing' | 'unknown';
  authentication: 'configured' | 'login-detected' | 'needs-connection' | 'incompatible' | 'unknown';
  verification: 'untested';
  nextAction: 'use-and-test' | 'sign-in' | 'connect-token' | 'repair' | 'manual';
  reasonCode?: string;
  modelId?: string;
  modelChoices: Array<{ id: string; label: string; source: 'saved' | 'host-cache' | 'fallback'; updatedAt?: number }>;
}

export interface AvatarConnectionDiscovery {
  host: 'flujo-server';
  platform: string;
  checkedAt: number;
  candidates: AvatarConnectionCandidate[];
}

export interface AvatarWorldObject {
  id: string;
  name: string;
  kind: 'flow' | 'app' | 'persona' | 'automation' | 'meeting' | 'artifact' | 'package';
  state: string;
  href: string;
  canTalk?: boolean;
  resource?: { conversationId: string; id: string; kind: 'text' | 'image' | 'audio' | 'blob' | 'link'; mimeType?: string; size: number; createdAt: number };
}

/** As many things as the scene paints in full. The others are lights far away. */
export const NEAR_IN_WORLD = 80;

export interface AvatarWorldSnapshot {
  checkedAt: number;
  /** Who does the work there. Nobody while no AI is connected that can use apps. */
  workModel: { modelId: string; label: string } | null;
  /** The things that stand near, some of each kind. */
  objects: AvatarWorldObject[];
  /** All there are. */
  counts: Record<AvatarWorldObject['kind'], number>;
  unavailable: string[];
}

/** Which saved OpenRouter connection the World voice uses. */
export interface AvatarVoiceChoice {
  setByAdministrator: boolean;
  selected: string | null;
  options: Array<{ modelId: string; label: string }>;
}
