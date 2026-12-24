import type { UltrateamEvent } from '@/shared/types/ultrateam';

/**
 * The team graph's replay (#1870): one message after another, each held for a
 * moment while a pulse travels along its edge. The player moves at most one
 * message per animation frame, so no message is skipped at any speed.
 */

export interface ReplaySnapshot {
  /** The message shown now. */
  index: number;
  /** The shown message changed with this step. */
  changed: boolean;
  /** How far the pulse travelled along its edge (0 to 1). */
  progress: number;
  /** Milliseconds into the whole replay, and its whole length. */
  position: number;
  duration: number;
  finished: boolean;
}

export const REPLAY_HOLD_MS = 900;
export const REPLAY_SPEEDS = [0.5, 1, 2, 4, 8] as const;

export class ReplayEngine {
  private count = 0;
  private holdMs = REPLAY_HOLD_MS;
  private index = 0;
  private elapsed = 0;
  private finished = true;

  constructor(count = 0, holdMs = REPLAY_HOLD_MS) {
    this.configure(count, holdMs);
  }

  configure(count: number, holdMs = this.holdMs): ReplaySnapshot {
    this.count = Math.max(0, Math.floor(Number(count) || 0));
    this.holdMs = Math.max(100, Number(holdMs) || REPLAY_HOLD_MS);
    this.index = 0;
    this.elapsed = 0;
    this.finished = this.count === 0;
    return this.snapshot(false);
  }

  /** More messages arrived: the replay goes on with them instead of starting over. */
  grow(count: number): ReplaySnapshot {
    const next = Math.max(this.count, Math.floor(Number(count) || 0));
    if (next > this.count) this.finished = false;
    this.count = next;
    return this.snapshot(false);
  }

  seek(index: number): ReplaySnapshot {
    if (this.count === 0) return this.snapshot(false);
    this.index = Math.max(0, Math.min(this.count - 1, Math.floor(Number(index) || 0)));
    this.elapsed = 0;
    this.finished = false;
    return this.snapshot(true);
  }

  advance(deltaMs: number, speed = 1): ReplaySnapshot {
    if (this.finished) return this.snapshot(false);
    this.elapsed += Math.max(0, Number(deltaMs) || 0) * Math.max(0.1, Number(speed) || 1);
    let changed = false;
    if (this.elapsed >= this.holdMs) {
      if (this.index + 1 < this.count) {
        this.elapsed -= this.holdMs;
        // One message per step at most, so a slow frame never skips one.
        this.elapsed = Math.min(this.elapsed, this.holdMs - 1);
        this.index++;
        changed = true;
      } else {
        this.elapsed = this.holdMs;
        this.finished = true;
      }
    }
    return this.snapshot(changed);
  }

  snapshot(changed = false): ReplaySnapshot {
    return {
      index: this.index, changed, progress: Math.min(1, this.elapsed / this.holdMs),
      position: this.index * this.holdMs + Math.min(this.elapsed, this.holdMs),
      duration: this.count * this.holdMs, finished: this.finished,
    };
  }
}

export type MessageEvent = Extract<UltrateamEvent, { type: 'message_sent' }>;

const messageKey = (message: MessageEvent) => message.groupId ?? message.messageId;

/** The team's messages in order after the `known` ones, a team-wide message once (the board keeps one row per recipient). */
export function messagesOf(events: UltrateamEvent[], known: MessageEvent[] = []): MessageEvent[] {
  const seen = new Set(known.map(messageKey));
  const added: MessageEvent[] = [];
  for (const event of events) {
    if (event.topic !== 'message' || event.type !== 'message_sent' || seen.has(messageKey(event))) continue;
    seen.add(messageKey(event));
    added.push(event);
  }
  return added.length ? [...known, ...added] : known;
}

/** "team" for a message to everyone, else its one recipient. */
export function recipientOf(message: MessageEvent): string {
  return message.audience === 'team' ? 'team' : message.to;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  count: number;
  /** Indexes into the message list. */
  messages: number[];
}

/** Messages grouped by sender → recipient, one edge each (a team-wide message goes to every other member). */
export function edgesOf(messages: MessageEvent[], members: string[]): GraphEdge[] {
  const edges = new Map<string, GraphEdge>();
  messages.forEach((message, index) => {
    const targets = recipientOf(message) === 'team' ? members.filter((member) => member !== message.from) : [message.to];
    for (const to of targets) {
      const id = `${message.from}->${to}`;
      const edge = edges.get(id) ?? { id, from: message.from, to, count: 0, messages: [] };
      edge.count++;
      edge.messages.push(index);
      edges.set(id, edge);
    }
  });
  return [...edges.values()];
}

/** The two control points of the curve from (x1, y1) to (x2, y2) bent by `bend`. */
function curveControls(x1: number, y1: number, x2: number, y2: number, bend: number): [number, number, number, number] {
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  // Both control points sit off the straight line, on the same side, so a→b and b→a never overlap.
  const cx = (x1 + x2) / 2 - ((y2 - y1) / length) * bend;
  const cy = (y1 + y2) / 2 + ((x2 - x1) / length) * bend;
  return [x1 + (cx - x1) * 0.9, y1 + (cy - y1) * 0.9, x2 + (cx - x2) * 0.9, y2 + (cy - y2) * 0.9];
}

/** A point on the cubic curve from (x1, y1) to (x2, y2) bent by `bend`, at t (0 to 1). */
export function curvePoint(x1: number, y1: number, x2: number, y2: number, bend: number, t: number): { x: number; y: number } {
  const [c1x, c1y, c2x, c2y] = curveControls(x1, y1, x2, y2, bend);
  const u = 1 - t;
  return {
    x: u * u * u * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2,
    y: u * u * u * y1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y2,
  };
}

/** The SVG path of the same curve. */
export function curvePath(x1: number, y1: number, x2: number, y2: number, bend: number): string {
  const [c1x, c1y, c2x, c2y] = curveControls(x1, y1, x2, y2, bend);
  return `M ${x1} ${y1} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${x2} ${y2}`;
}
