import { magicLinkPath } from '@/frontend/utils/magicLink';

/** What has a page of its own on the machine it is on. */
export type ThereKind = 'chats' | 'agents' | 'personas' | 'meetings';

export function pathThere(kind: ThereKind, id: string): string {
  switch (kind) {
    case 'chats': return magicLinkPath({ kind: 'conversation', id });
    case 'agents': return magicLinkPath({ kind: 'flow', id });
    case 'personas': return `/personas/${encodeURIComponent(id)}`;
    case 'meetings': return `/meetings?${new URLSearchParams({ meeting: id }).toString()}`;
  }
}
