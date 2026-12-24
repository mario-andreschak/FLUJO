/** One entry of a ZIP file. `offset` is where its header starts, `end` where the next entry may start. */
export interface ZipMember {
  name: string;
  directory: boolean;
  size: number;
  compressed: number;
  crc: number;
  method: number;
  mode: number;
  time: number;
  flags: number;
  offset: number;
  end: number;
  /** What its writer wants to know about it when it goes on after an interruption. */
  note?: { stamp: string; sha256: string; moment?: unknown };
}

export const LOCAL = 0x04034b50;
export const CENTRAL = 0x02014b50;
export const DESCRIPTOR = 0x08074b50;
export const END = 0x06054b50;
export const END64 = 0x06064b50;
export const LOCATOR64 = 0x07064b50;
export const LARGE = 0x0001;

export const FULL32 = 0xffffffff;
export const FULL16 = 0xffff;
export const STORED = 0;
export const DEFLATED = 8;
export const HAS_DESCRIPTOR = 0x0008;
export const UTF8_NAMES = 0x0800;
export const DIRECTORY_TYPE = 0o040000;
export const FILE_TYPE = 0o100000;
