import type { ZipWriter } from '@/backend/utils/zip/zipWriter';
import { classifyAttachment } from '@/shared/chatAttachments/formats';

/** What text shrinks to when it is packed, before any was. */
const GUESSED_SHARE = 0.1;
/** Once this much text is packed, what really became of it counts as much as the guess. */
const GUESS_WEIGHS = 1024 ** 2;

export const isTextContent = (name: string, mimeType?: string) => classifyAttachment(name, mimeType).family === 'text';

/** How much room on the disk the rest of a backup takes. Text shrinks; everything else is taken to stay as large as it is. */
export class RoomToCome {
  private readonly left = { text: 0, other: 0 };
  private readonly packedText = { from: GUESS_WEIGHS, to: GUESS_WEIGHS * GUESSED_SHARE };

  get bytes(): number { return Math.ceil(this.left.text * this.packedText.to / this.packedText.from + this.left.other); }

  add(bytes: number, isText: boolean): void { this.left[isText ? 'text' : 'other'] += bytes; }

  /** These bytes are packed, or will not come. */
  done(bytes: number, isText: boolean): void { this.add(-bytes, isText); }

  /** What text of this size really became. */
  learn(bytes: number, zip: ZipWriter, names: string[]): void {
    this.packedText.from += bytes;
    this.packedText.to += names.reduce((sum, name) => sum + (zip.member(name)?.compressed ?? 0), 0);
  }
}
