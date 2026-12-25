import { promises as fs } from 'node:fs';
import os from 'node:os';
import { getInstallMode } from '@/utils/paths';

/** A real network card, also when the container shares the network of its computer, has a device behind it. */
const isCard = (name: string) => fs.access(`/sys/class/net/${name}/device`).then(() => true, () => false);
/** A container that was given an address of its own in the network around it (macvlan, ipvlan). */
const hasOwnAddress = (name: string) => fs.readFile(`/sys/class/net/${name}/uevent`, 'utf8').then(text => /^DEVTYPE=(?:mac|ip)vlan$/m.test(text), () => false);

/** The network interfaces of a container that end at its own computer, such as Docker's `eth0`: no other computer reaches the addresses there. */
export async function innerInterfaces(): Promise<ReadonlySet<string>> {
  if (getInstallMode() !== 'container') return new Set();
  const names = Object.keys(os.networkInterfaces());
  const outer = await Promise.all(names.map(async name => await isCard(name) || hasOwnAddress(name)));
  return new Set(names.filter((_, index) => !outer[index]));
}
