import fs from 'node:fs';
import path from 'node:path';
import { isTooYoungToTell } from '@/utils/youngFile';
import { waitUntil } from './waitFor';

const isYoung = (file: string) => isTooYoungToTell(fs.lstatSync(file, { bigint: true }), Date.now());

/** Until everything in a folder that was written just now is old enough for its times to tell about the next change. */
export function untilTimesTell(folder: string): Promise<void> {
  const files = [folder, ...fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).map(name => path.join(folder, name))];
  return waitUntil(() => !files.some(isYoung));
}
