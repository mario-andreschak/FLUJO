import sharp from 'sharp';
import type OpenAI from 'openai';
import { prepareImageInput } from '@/backend/execution/flow/handlers/prepareImageInput';
import { estimateWireInputTokens, imageTokens } from '@/backend/execution/flow/handlers/wireTokenEstimate';

describe('automatic image preparation', () => {
  let original: Buffer;
  beforeAll(async () => {
    original = await sharp({ create: { width: 7680, height: 4320, channels: 3, background: '#123456' } })
      .composite([{ input: Buffer.from('<svg width="7680" height="4320"><text x="100" y="200" font-size="120" fill="white">Exact source 8K</text></svg>') }])
      .png().toBuffer();
  });
  it.each([1024, 2048, 4096, 16_384, 200_000, 1_050_000])(
    'fits a real 8K image inside a %i-token input budget, preserving source identity', async inputBudget => {
    const url = 'data:image/png;base64,' + original.toString('base64');
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: [
      { type: 'text', text: 'Read the image.' }, { type: 'image_url', image_url: { url } },
    ] }];
    const preserve = jest.fn(async () => 'flujo://run/test/original');
    const wire = await prepareImageInput(messages, { inputBudget, preserve });
    expect(estimateWireInputTokens(wire)).toBeLessThan(inputBudget);
    expect(messages[0].content).toEqual([
      { type: 'text', text: 'Read the image.' }, { type: 'image_url', image_url: { url } },
    ]);
    expect(preserve).toHaveBeenCalledWith(url);
    const part = (wire[0].content as OpenAI.ChatCompletionContentPart[]).find(p => p.type === 'image_url')!;
    const size = await sharp(Buffer.from(part.image_url.url.split(',')[1], 'base64')).metadata();
    expect(size.width).toBeLessThanOrEqual(4096);
    expect(size.width! / size.height!).toBeCloseTo(7680 / 4320, 0);
  });
  it.each(['jpeg', 'webp', 'gif'] as const)('prepares %s input before estimating the outgoing image', async format => {
    const bytes = await sharp(original).toFormat(format).toBuffer();
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'data:image/' + format + ';base64,' + bytes.toString('base64') } },
    ] }];
    expect(estimateWireInputTokens(await prepareImageInput(messages, { inputBudget: 2048 }))).toBeLessThan(2048);
  });
  it('shares one budget between multiple images and leaves room for instructions and tools', async () => {
    const url = 'data:image/png;base64,' + original.toString('base64');
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: [
      { type: 'text', text: 'Keep this instruction. '.repeat(100) },
      ...Array.from({ length: 6 }, () => ({ type: 'image_url' as const, image_url: { url } })),
    ] }];
    const tools: OpenAI.ChatCompletionFunctionTool[] = [{ type: 'function', function: {
      name: 'read_resource', description: 'Read the original image.', parameters: { type: 'object' },
    } }];
    const wire = await prepareImageInput(messages, { inputBudget: 4096, tools });
    expect(estimateWireInputTokens(wire, tools)).toBeLessThan(4096);
    expect(wire[0].content?.[0]).toEqual(messages[0].content?.[0]);
  });
  it('does not treat a textual data URL as a native image', async () => {
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: 'data:image/png;base64,' + original.toString('base64') }];
    expect(await prepareImageInput(messages, { inputBudget: 100 })).toBe(messages);
    expect(estimateWireInputTokens(messages)).toBeGreaterThan(100);
  });
  it('pages out the older overview after a crop when a tiny window cannot afford both image encoders', async () => {
    const url = 'data:image/png;base64,' + original.toString('base64');
    const crop = 'data:image/png;base64,' + (await sharp(original).extract({ left: 80, top: 80, width: 800, height: 200 }).png().toBuffer()).toString('base64');
    const source: OpenAI.ChatCompletionMessageParam[] = [
      { role: 'user', content: [{ type: 'text', text: 'Read the original code.' }, { type: 'image_url', image_url: { url } }] },
      { role: 'user', content: [{ type: 'text', text: 'Requested crop.' }, { type: 'image_url', image_url: { url: crop } }] },
    ];
    const before = JSON.stringify(source);
    const wire = await prepareImageInput(source, { inputBudget: 1690,
      preserve: async value => value === url ? 'flujo://run/test/full-original' : 'flujo://run/test/crop' });
    expect(JSON.stringify(source)).toBe(before);
    const views = wire.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url') : []);
    expect(views).toHaveLength(1);
    expect(JSON.stringify(wire[0])).toContain('flujo://run/test/full-original');
    expect(JSON.stringify(wire[1])).toContain('Requested crop.');
    expect(estimateWireInputTokens(wire)).toBeLessThan(1690);
  });
  it('preserves lossy WebP and JPEG formats when resizing instead of inflating them into PNG (#1812)', async () => {
    // High-frequency noise compresses well as WebP/JPEG but explodes when re-encoded as lossless PNG.
    let seed = 181200001;
    const raw = Buffer.alloc(1600 * 900 * 3);
    for (let i = 0; i < raw.length; i++) {
      seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; raw[i] = seed & 255;
    }
    const webp = await sharp(raw, { raw: { width: 1600, height: 900, channels: 3 } }).webp({ quality: 80 }).toBuffer();
    const jpeg = await sharp(raw, { raw: { width: 1600, height: 900, channels: 3 } }).jpeg({ quality: 80 }).toBuffer();
    const webpUrl = 'data:image/webp;base64,' + webp.toString('base64');
    const jpegUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64');

    const [preparedWebp] = await prepareImageInput([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: webpUrl } }] },
    ], { maxImageTokens: 3000 });
    const webpOut = (preparedWebp.content as OpenAI.ChatCompletionContentPartImage[])[0].image_url.url;
    expect(webpOut.startsWith('data:image/webp;base64,')).toBe(true);
    const webpOutBytes = Buffer.from(webpOut.split(',')[1], 'base64');
    const webpMeta = await sharp(webpOutBytes).metadata();
    expect(webpMeta.format).toBe('webp');
    expect(webpMeta.width!).toBeLessThan(1600);
    const pngRef = await sharp(webp).resize(webpMeta.width!, webpMeta.height!, { fit: 'fill' }).png().toBuffer();
    expect(webpOutBytes.length).toBeLessThan(pngRef.length / 2);

    const [preparedJpeg] = await prepareImageInput([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: jpegUrl } }] },
    ], { maxImageTokens: 3000 });
    const jpegOut = (preparedJpeg.content as OpenAI.ChatCompletionContentPartImage[])[0].image_url.url;
    expect(jpegOut.startsWith('data:image/jpeg;base64,')).toBe(true);
    const jpegOutBytes = Buffer.from(jpegOut.split(',')[1], 'base64');
    const jpegMeta = await sharp(jpegOutBytes).metadata();
    expect(jpegMeta.format).toBe('jpeg');
    expect(jpegMeta.width!).toBeLessThan(1600);
    const jpegPngRef = await sharp(jpeg).resize(jpegMeta.width!, jpegMeta.height!, { fit: 'fill' }).png().toBuffer();
    expect(jpegOutBytes.length).toBeLessThan(jpegPngRef.length / 2);
  });

  it('parses WebP VP8, VP8L, and VP8X dimensions in imageTokens instead of falling back to 8192 (#1812)', async () => {
    const vp8 = await sharp({ create: { width: 320, height: 192, channels: 3, background: '#123456' } })
      .webp({ quality: 80 }).toBuffer();
    const vp8l = await sharp({ create: { width: 320, height: 192, channels: 3, background: '#123456' } })
      .webp({ lossless: true }).toBuffer();
    const vp8x = await sharp({ create: { width: 320, height: 192, channels: 4, background: { r: 18, g: 52, b: 86, alpha: 0.5 } } })
      .webp({ quality: 80 }).toBuffer();
    expect(vp8.subarray(12, 16).toString('ascii')).toBe('VP8 ');
    expect(vp8l.subarray(12, 16).toString('ascii')).toBe('VP8L');
    expect(vp8x.subarray(12, 16).toString('ascii')).toBe('VP8X');
    const expected = Math.ceil(320 / 32) * Math.ceil(192 / 32) * 3;
    expect(imageTokens('data:image/webp;base64,' + vp8.toString('base64'))).toBe(expected);
    expect(imageTokens('data:image/webp;base64,' + vp8l.toString('base64'))).toBe(expected);
    expect(imageTokens('data:image/webp;base64,' + vp8x.toString('base64'))).toBe(expected);
  });

  it('never removes an image whose original could not be preserved', async () => {
    const url = 'data:image/png;base64,' + original.toString('base64');
    const source: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: [
      { type: 'image_url', image_url: { url } }, { type: 'image_url', image_url: { url } },
    ] }];
    const wire = await prepareImageInput(source, { inputBudget: 1690, preserve: async () => undefined });
    expect(wire.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url') : [])).toHaveLength(2);
  });
  it('stops preparation on cancellation before decoding', async () => {
    const messages: OpenAI.ChatCompletionMessageParam[] = [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'data:image/png;base64,' + original.toString('base64') } },
    ] }];
    await expect(prepareImageInput(messages, { shouldAbort: () => true })).rejects.toMatchObject({ name: 'AbortError' });
  });
});
