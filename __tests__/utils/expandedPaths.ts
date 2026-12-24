import { promises as fs } from 'node:fs';
import path from 'node:path';

/**
 * Lets `fs.promises.realpath` answer the way Windows does for a folder that is
 * addressed by its short name: with another spelling of the same place.
 */
export function answerWithExpandedPaths(): void {
  const actual = fs.realpath.bind(fs);
  jest.spyOn(fs, 'realpath').mockImplementation((async (target: string) => {
    const resolved = await actual(target);
    const { root } = path.parse(resolved);
    return path.join(root, 'Expanded Short Name', resolved.slice(root.length));
  }) as typeof fs.realpath);
}
