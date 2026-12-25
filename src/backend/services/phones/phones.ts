import { stat } from 'node:fs/promises';
import os from 'node:os';
import { isFleetError } from '@/backend/services/fleet/errors';
import { FleetKeysWaitingError, openFleetSecret, sealFleetSecret } from '@/backend/services/fleet/sealing';
import { installState, readFleetState, updateFleetState } from '@/backend/services/fleet/store';
import type { PhoneAddress, PhoneChoices, PhoneView } from '@/shared/types/phones';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { newSenderKeys, type SenderKeys } from './seal';
import type { PhoneOwner } from './whoHears';

const log = createLogger('backend/services/phones/phones');

/** A phone that is told about the chats of one person. */
export interface Phone {
  id: string;
  /** Sealed: whoever has it could send to this phone. */
  address: string;
  /** Its maker allows no message that shows nothing. */
  mustAlwaysShow?: true;
  /** Where the page is opened there. */
  origin: string;
  name: string;
  since: number;
  choices: PhoneChoices;
  owner: PhoneOwner;
  /** What was new in the chats of this FLUJO up to then is old for this phone. Missing until the first look. */
  from?: number;
  /** The newest thing this phone was told about each chat. */
  told: Record<string, number>;
  /** The messages that may still stand on the phone, and the chats each one is about. */
  shown: Record<string, string[]>;
  isWaiting?: true;
}

interface Home {
  place: string;
  folder: string;
}

interface PhonesFile {
  version: 1;
  home?: Home;
  /** The private one is sealed. */
  keys?: SenderKeys;
  phones: Phone[];
}

const FILE = 'phones.json';
const EMPTY: PhonesFile = { version: 1, phones: [] };

/** Where this FLUJO is. A folder that was moved, or a computer with a new name, is still the same home. */
async function homeNow(): Promise<Home> {
  const folder = getDataDir();
  const { ino, birthtimeMs } = await stat(folder);
  return { place: `${os.hostname()}:${folder}`, folder: `${ino}:${birthtimeMs}` };
}

const myHome = (): Promise<Home> => {
  const known = installState<{ home?: Promise<Home> }>('phonesHome', () => ({}));
  known.home ??= homeNow().catch((error) => {
    known.home = undefined;
    throw error;
  });
  return known.home;
};

/** A copy of this FLUJO somewhere else does not send to the phones of the first one as well. */
const phonesHere = ({ home, phones }: PhonesFile, now: Home): Phone[] =>
  !home || home.place === now.place || home.folder === now.folder ? phones : [];

export async function readPhones(): Promise<Phone[]> {
  const file = await readFleetState(FILE, EMPTY);
  return file.phones.length ? phonesHere(file, await myHome()) : [];
}

export async function changePhones(change: (phones: Phone[]) => Phone[]): Promise<void> {
  const home = await myHome();
  await updateFleetState(FILE, EMPTY, (file) => {
    const before = phonesHere(file, home);
    const phones = change(before);
    return { value: phones === before ? file : { ...file, home, phones }, result: undefined };
  });
}

/** A phone that was removed meanwhile stays removed. */
export const changePhone = (id: string, change: (phone: Phone) => Phone): Promise<void> =>
  changePhones((phones) => phones.map((phone) => phone.id === id ? change(phone) : phone));

export const removePhones = (isRemoved: (phone: Phone) => boolean): Promise<void> =>
  changePhones((phones) => phones.some(isRemoved) ? phones.filter((phone) => !isRemoved(phone)) : phones);

export const viewOf = ({ id, name, since, choices, isWaiting }: Phone): PhoneView => ({ id, name, since, choices, ...(isWaiting ? { isWaiting } : {}) });

async function opened({ publicKey, privateKey }: SenderKeys): Promise<SenderKeys | undefined> {
  try {
    return { publicKey, privateKey: await openFleetSecret(privateKey) };
  } catch (error) {
    if (!isFleetError(error) || error instanceof FleetKeysWaitingError) throw error;
    log.warn('The key for messages to phones cannot be opened any more. There is a new one, and each phone asks for messages again when FLUJO is opened on it.', error);
    return undefined;
  }
}

/** The keys that prove to the makers of phones that a message is from this FLUJO. They are made once. */
export async function senderKeys(): Promise<SenderKeys> {
  const { keys } = await readFleetState(FILE, EMPTY);
  const known = keys && await opened(keys);
  if (known) return known;
  const home = await myHome();
  return updateFleetState(FILE, EMPTY, async (file) => {
    const saved = file.keys && file.keys.publicKey !== keys?.publicKey ? await opened(file.keys) : undefined;
    if (saved) return { value: file, result: saved };
    const made = newSenderKeys();
    const sealed = { publicKey: made.publicKey, privateKey: await sealFleetSecret(made.privateKey) };
    return { value: { ...file, home, keys: sealed, phones: file.keys ? [] : phonesHere(file, home) }, result: made };
  });
}

export const sealAddress = ({ endpoint, keys }: PhoneAddress): Promise<string> =>
  sealFleetSecret(JSON.stringify({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }));

export const openAddress = async ({ address }: Phone): Promise<PhoneAddress> => JSON.parse(await openFleetSecret(address)) as PhoneAddress;
