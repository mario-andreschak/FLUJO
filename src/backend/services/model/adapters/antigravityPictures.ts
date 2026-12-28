import type { ImagePart } from './messageUtils';

export interface AntigravityPicture {
  type: 'image';
  data: string;
  mimeType: string;
}

/** What Gemini reads. Any other kind would end the whole request. */
const READABLE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif']);
/** Google takes 20 MB with one request, the text included. */
const ROOM = 18 * 1024 * 1024;

/** The pictures of a request, the newest first in line for the room, and what the AI reads about those that stay behind. */
export function picturesForAntigravity(images: readonly ImagePart[], isTaken: boolean): { pictures: AntigravityPicture[]; notes: string[] } {
  if (images.length > 0 && !isTaken) return { pictures: [], notes: [`[${images.length} attached: pictures cannot be sent with this version of Antigravity.]`] };
  const pictures: AntigravityPicture[] = [];
  const notes: string[] = [];
  let room = ROOM;
  let tooMuch = 0;
  for (const { base64, mimeType, url } of [...images].reverse()) {
    const lower = (mimeType ?? '').toLowerCase();
    const kind = lower === 'image/jpg' ? 'image/jpeg' : lower;
    if (!base64) notes.push(`[Picture at ${url}]`);
    else if (!READABLE.has(kind)) notes.push(`[Picture not sent: this AI cannot read ${kind}. Ask for a PNG or JPEG copy if you need it.]`);
    else if (base64.length > room) { room = 0; tooMuch += 1; }
    else { room -= base64.length; pictures.unshift({ type: 'image', data: base64, mimeType: kind }); }
  }
  if (tooMuch > 0) notes.push(`[${tooMuch} ${tooMuch === 1 ? 'picture' : 'pictures'} not sent: too much for one request. Ask for a smaller copy if you need it.]`);
  return { pictures, notes };
}
