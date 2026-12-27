// The few things the app itself remembers: where its window was, what closing it means, and where FLUJO was installed when nothing else says it.
import { readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DEFAULTS = Object.freeze({ keepRunning: true, toldAboutTray: false, toldAboutUpdateAt: 0, window: null, installedIn: null });

export class Preferences {
  #file;
  #values;
  #saving = Promise.resolve();

  constructor(file) {
    this.#file = file;
    let saved = {};
    try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { /* First start, or a file cut off by a crash: defaults. */ }
    this.#values = { ...DEFAULTS, ...saved };
  }

  get(name) { return this.#values[name]; }

  set(name, value) {
    this.#values = { ...this.#values, [name]: value };
    const text = `${JSON.stringify(this.#values, null, 2)}\n`;
    this.#saving = this.#saving.then(async () => {
      await mkdir(path.dirname(this.#file), { recursive: true });
      await writeFile(`${this.#file}.new`, text);
      await rename(`${this.#file}.new`, this.#file);
    }).catch(() => {});
    return this.#saving;
  }
}

/** The saved window place, if enough of it is still on a screen; a monitor may be gone since. */
export function visibleBounds(saved, workAreas) {
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return null;
  const overlap = (area) => Math.max(0, Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x))
    * Math.max(0, Math.min(saved.y + saved.height, area.y + area.height) - Math.max(saved.y, area.y));
  return workAreas.some((area) => overlap(area) >= 200 * 200) ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : null;
}
