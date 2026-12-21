import { FLEET_SCOPES, type FleetLinkRecord, type FleetScope } from '@/shared/types/fleet';
import { createLogger } from '@/utils/logger';
import { inFleetQueue, readFleetFile, readFleetFileCached, writeFleetFile } from './store';

const log = createLogger('backend/services/fleet/linkStore');

/**
 * `<data>/fleet/links.json`: every machine this install is linked with. Read on every fleet call and every loopback
 * request a peer makes, so reads are cached until the file changes. Kept small on purpose: the proxy imports it
 * through internalAuth.ts, so it must not pull in pairing or transport code.
 */

export const LINKS_FILE = 'links.json';

interface LinksFile {
  version: 1;
  links: FleetLinkRecord[];
}

const isScopeList = (value: unknown): value is FleetScope[] =>
  Array.isArray(value) && value.every(scope => (FLEET_SCOPES as readonly unknown[]).includes(scope));

function validLink(value: unknown): value is FleetLinkRecord {
  if (!value || typeof value !== 'object') return false;
  const link = value as Partial<FleetLinkRecord>;
  return typeof link.machineId === 'string' && !!link.card && typeof link.card === 'object'
    && link.card.machineId === link.machineId && typeof link.card.publicKey === 'string'
    && isScopeList(link.scopesGranted) && isScopeList(link.scopesHeld) && typeof link.pairedAt === 'string';
}

function parseLinks(value: unknown): LinksFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Partial<LinksFile>;
  if (file.version !== 1 || !Array.isArray(file.links)) return null;
  const links = file.links.filter(validLink);
  if (links.length !== file.links.length) log.warn(`links.json holds ${file.links.length - links.length} entries that are not links; they are left out.`);
  return { version: 1, links };
}

/** Every stored link, revoked ones included. */
export async function readAllLinks(): Promise<FleetLinkRecord[]> {
  return (await readFleetFileCached(LINKS_FILE, parseLinks))?.links ?? [];
}

/** The link to `machineId` when it exists and is not revoked. */
export async function readActiveLink(machineId: string): Promise<FleetLinkRecord | null> {
  const link = (await readAllLinks()).find(entry => entry.machineId === machineId);
  return link && !link.revokedAt ? link : null;
}

/** Changes links.json; `change` gets a copy and returns the next list plus a result for the caller. */
export function mutateLinks<T>(change: (links: FleetLinkRecord[]) => { links: FleetLinkRecord[]; result: T }): Promise<T> {
  return inFleetQueue(LINKS_FILE, async () => {
    const current = (await readFleetFile(LINKS_FILE, parseLinks))?.links ?? [];
    const { links, result } = change(structuredClone(current));
    await writeFleetFile(LINKS_FILE, { version: 1, links } satisfies LinksFile);
    return result;
  });
}
