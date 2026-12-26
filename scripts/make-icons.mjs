import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

/** All icons of the pages come from the one drawing of the desktop app. After a change of it: node scripts/make-icons.mjs */
const at = path => fileURLToPath(new URL(`../${path}`, import.meta.url));
const GROUND = '#e4eef0';
/** What a phone cuts off at most leaves four fifths of the width. */
const NEVER_CUT = 0.8;

const { data, info } = await sharp(at('desktop/icons/icon.png')).trim().png().toBuffer({ resolveWithObject: true });
const side = Math.max(info.width, info.height);
const drawing = size => sharp(data).resize(size, size, { fit: 'fill' });
const small = { palette: true, effort: 10 };

const round = size => drawing(size).png(small).toBuffer();
const onGround = async size => sharp({ create: { width: size, height: size, channels: 3, background: GROUND } })
  .composite([{ input: await drawing(Math.round(size * NEVER_CUT)).png().toBuffer() }]).png(small).toBuffer();

/** Android paints the small icon beside the time in one colour: only what is not transparent counts. */
async function oneColour(size) {
  const { data: pixels } = await drawing(size).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let at = 0; at < pixels.length; at += 4) {
    const light = (pixels[at] + pixels[at + 1] + pixels[at + 2]) / 3;
    pixels[at + 3] = Math.round(pixels[at + 3] * Math.min(1, Math.max(0, (light - 90) / 50)));
    pixels.fill(255, at, at + 3);
  }
  return sharp(pixels, { raw: { width: size, height: size, channels: 4 } }).png(small).toBuffer();
}

function icoOf(png) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head.writeUInt16LE(1, 10);
  head.writeUInt16LE(32, 12);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(head.length, 18);
  return Buffer.concat([head, png]);
}

await Promise.all(Object.entries({
  'public/icons/app-192.png': round(192),
  'public/icons/app-512.png': round(512),
  'public/icons/app-512-cut.png': onGround(512),
  'public/icons/apple-180.png': onGround(180),
  'public/icons/message-96.png': oneColour(96),
  'public/favicon.ico': drawing(256).png().toBuffer().then(icoOf),
}).map(async ([path, picture]) => writeFile(at(path), await picture)));
console.log(`Made the icons from a drawing of ${side} px.`);
