import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { readChatAttachment, type ReadAttachment } from '@/backend/services/chatAttachments/prepare';
import { TextBudget, walkXml, type TextStore } from '@/backend/services/chatAttachments/textBudget';
import { extractOfficeText } from '@/backend/services/chatAttachments/officeText';
import { openZip } from '@/backend/services/chatAttachments/zipEntries';
import type { ChatAttachmentLimits } from '@/shared/chatAttachments/limits';

const FIXTURES = path.join(process.cwd(), '__tests__', 'fixtures', 'chat-attachments');
const MiB = 1024 * 1024;
const LIMITS: ChatAttachmentLimits = { maxInlineBytes: 8 * MiB, maxTextCharacters: 400_000 };

async function prepare(name: string, limits: Partial<ChatAttachmentLimits> = {}, mimeType?: string): Promise<ReadAttachment> {
  const bytes = await readFile(path.join(FIXTURES, name));
  return readChatAttachment({ bytes, name, mimeType, limits: { ...LIMITS, ...limits } });
}

/** The unpacked size of a zip's first member, read from its central directory. */
function firstMemberSize(zip: Buffer): number {
  const endOfDirectory = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const directory = zip.readUInt32LE(endOfDirectory + 16);
  return zip.readUInt32LE(directory + 24);
}

function textOf(prepared: ReadAttachment): string {
  if (prepared.kind !== 'text') throw new Error(`expected text, got ${prepared.kind}: ${JSON.stringify(prepared.note)}`);
  return prepared.text;
}

describe('chat attachment preparation (#1224)', () => {
  it('reads a Word document with headings, lists, tables and line breaks', async () => {
    const prepared = await prepare('sample.docx');
    expect(prepared.note).toEqual({ code: 'text-extracted', values: { format: 'Word document' } });
    const text = textOf(prepared);
    expect(text).toContain('# Garden plan');
    expect(text).toContain('Plant tomatoes after the last frost & water daily.');
    expect(text).toContain('- Basil\n- Chives');
    expect(text).toContain('| Bed | Crop |\n| --- | --- |\n| North | Beans\ttall |');
    expect(text).toContain('Line one\nLine two');
  });

  it('reads every Excel sheet as CSV with dates, booleans and formula results', async () => {
    const text = textOf(await prepare('sample.xlsx'));
    expect(text).toBe([
      '## Sheet: Harvest',
      'Crop,Kilos,Picked',
      'Tomatoes,12.5,2026-01-01',
      '"Beans, green",25,,TRUE',
      '',
      '## Sheet: Notes',
      'Rain expected Friday',
    ].join('\n'));
  });

  it('reads PowerPoint slides in presentation order with speaker notes', async () => {
    const text = textOf(await prepare('sample.pptx'));
    expect(text).toBe([
      '## Slide 1',
      'Welcome to the club',
      'Meeting every Tuesday',
      '',
      '## Slide 2',
      'Budget',
      'Seeds: 40 euros',
      'Speaker notes: Ask about the compost bin',
    ].join('\n'));
  });

  it('reads OpenDocument text, spreadsheets and presentations', async () => {
    expect(textOf(await prepare('sample.odt'))).toBe('# Club rules\n\nBring your own gloves.\nShare the tools.\n\n- Close the gate');
    // The file pads rows with 16,000 empty cells and a million empty rows; none of it is expanded.
    expect(textOf(await prepare('sample.ods'))).toBe('## Sheet: Plots\nPlot,Owner\n7,Ana');
    expect(textOf(await prepare('sample.odp'))).toBe('## Slide 1\nHarvest party\n\n## Slide 2\nBring a dish\nSpeaker notes: Remind people twice');
  });

  it('keeps a PDF as a PDF and reports its pages', async () => {
    const prepared = await prepare('sample.pdf');
    expect(prepared).toMatchObject({ kind: 'pdf', pages: 2, hasText: true, note: { code: 'pdf', values: { pages: 2 } } });
  });

  it('marks a PDF without a text layer so the person knows text-only models cannot see it', async () => {
    const prepared = await prepare('scanned.pdf');
    expect(prepared).toEqual({ kind: 'pdf', pages: 1, hasText: false, note: { code: 'pdf-no-text', values: { pages: 1 } } });
  });

  it('sends the text of a PDF that is too large to send as a file, page by page', async () => {
    const prepared = await prepare('sample.pdf', { maxInlineBytes: 100 });
    expect(prepared.note).toEqual({ code: 'pdf-as-text', values: { pages: 2 } });
    expect(textOf(prepared)).toMatch(/^## Page 1\nQuarterly garden report\nTomatoes did well\n\n## Page 2\n/);
  });

  it('lists a ZIP file and reads the text, code and documents inside', async () => {
    const prepared = await prepare('sample.zip');
    expect(prepared.note).toEqual({ code: 'archive', values: { files: 5 } });
    const text = textOf(prepared);
    expect(text).toContain('Files in this archive (5):');
    for (const name of ['notes.txt', 'data/plots.csv', 'docs/plan.docx', 'photo.png', 'tool.bin']) expect(text).toContain(`- ${name}`);
    expect(text).toContain('### notes.txt\n```\nWater the seedlings.\n```');
    expect(text).toContain('### data/plots.csv\n```csv\nplot,owner\n7,Ana\n\n```');
    expect(text).toContain('### docs/plan.docx (Word document, text extracted)\n# Garden plan');
    expect(text).not.toContain('### photo.png');
  });

  it('unpacks a .tar.gz file', async () => {
    const text = textOf(await prepare('sample.tar.gz'));
    expect(text).toContain('Files in this archive (2):');
    expect(text).toContain('### readme.md\n```markdown\n# Seeds\nKeep them dry.\n```');
    expect(text).toContain('### src/app.ts\n```typescript\nexport const plots = 12;\n\n```');
  });

  it.each([
    ['sample.bmp', 'BMP image'],
    ['sample.tiff', 'TIFF image'],
    ['sample.heic', 'HEIC photo'],
    ['sample.svg', 'SVG drawing'],
  ])('converts %s into an image every vision model reads', async (name, format) => {
    const prepared = await prepare(name);
    if (prepared.kind !== 'image') throw new Error(JSON.stringify(prepared));
    expect(prepared.note).toEqual({ code: 'image-converted', values: { format } });
    expect(prepared.mimeType).toBe('image/png');
    const bytes = Buffer.from(prepared.dataUrl.split(',')[1], 'base64');
    const metadata = await sharp(bytes).metadata();
    expect(metadata.format).toBe('png');
    expect(metadata.width).toBeGreaterThan(0);
  });

  it('keeps an iPhone photo this computer cannot convert, for models that read it', async () => {
    // HEVC-coded HEIC needs a decoder sharp does not ship; any unreadable HEIC takes this path.
    const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(32, 7)]);
    const prepared = await readChatAttachment({ bytes, name: 'IMG_0042.HEIC', limits: LIMITS });
    expect(prepared).toEqual({
      kind: 'image',
      dataUrl: `data:image/heic;base64,${bytes.toString('base64')}`,
      mimeType: 'image/heic',
      note: { code: 'image-original', values: { format: 'HEIC photo' } },
    });
    const tooBig = await readChatAttachment({ bytes, name: 'IMG_0042.HEIC', limits: { ...LIMITS, maxInlineBytes: 10 } });
    expect(tooBig).toEqual({ kind: 'note', note: { code: 'failed', values: { reason: 'image' } } });
  });

  it('decodes the colours of a BMP correctly', async () => {
    const prepared = await prepare('sample.bmp');
    if (prepared.kind !== 'image') throw new Error('expected an image');
    const { data } = await sharp(Buffer.from(prepared.dataUrl.split(',')[1], 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    // The file stores rows bottom-up and colours as blue-green-red: the top row is red, green.
    expect([...data.subarray(0, 3)]).toEqual([255, 0, 0]);
    expect([...data.subarray(3, 6)]).toEqual([0, 255, 0]);
    expect([...data.subarray(6, 9)]).toEqual([0, 0, 255]);
  });

  it('shrinks an image that is too large to send', async () => {
    // About 1.4 MB as PNG: far over the limit, without spending seconds on a huge source picture.
    const big = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
    const prepared = await readChatAttachment({ bytes: big, name: 'noise.png', limits: { ...LIMITS, maxInlineBytes: 200_000 } });
    if (prepared.kind !== 'image') throw new Error(JSON.stringify(prepared));
    expect(prepared.note.code).toBe('image-reduced');
    expect(Buffer.from(prepared.dataUrl.split(',')[1], 'base64').length).toBeLessThanOrEqual(200_000);
  });

  it('turns unreadable files into notes instead of errors', async () => {
    expect(await prepare('sample.bin')).toEqual({ kind: 'note', note: { code: 'name-only' } });
    const legacy = await readChatAttachment({ bytes: Buffer.from([0, 0x6f, 0x6c, 0x64, 0xff]), name: 'budget.xls', limits: LIMITS });
    expect(legacy).toEqual({ kind: 'note', note: { code: 'legacy-office', values: { format: 'Excel 97-2003 workbook' } } });
    const broken = await readChatAttachment({ bytes: Buffer.from('not a zip'), name: 'broken.docx', limits: LIMITS });
    expect(broken).toEqual({ kind: 'note', note: { code: 'failed', values: { reason: 'damaged' } } });
    const brokenPdf = await readChatAttachment({ bytes: Buffer.from('%PDF-1.4 nonsense'), name: 'broken.pdf', limits: LIMITS });
    expect(brokenPdf).toEqual({ kind: 'note', note: { code: 'failed', values: { reason: 'damaged' } } });
  });

  it('stops at the text it can use from a tiny compressed archive member', async () => {
    // generate.mjs builds this file once; compressing 40 MiB in every run made the test slow under load.
    const bomb = await readFile(path.join(FIXTURES, 'bomb.docx'));
    expect(bomb.length).toBeLessThan(MiB);
    expect(firstMemberSize(bomb)).toBeGreaterThan(40 * MiB);
    const out = new TextBudget({ maxCharacters: 1000, maxHeldCharacters: 16 * MiB });
    await extractOfficeText(await openZip(bomb), 'word', out);
    expect({ length: out.toString().length, cut: out.cut }).toEqual({ length: 1000, cut: true });
  });

  function memoryStore(): TextStore & { text: string } {
    return { text: '', write(text) { this.text += text; }, settled: async () => undefined };
  }

  it('writes a text of any length to its store and holds only its start', async () => {
    const store = memoryStore();
    const out = new TextBudget({ maxCharacters: 1000, maxHeldCharacters: 64 * MiB, store });
    await extractOfficeText(await openZip(await readFile(path.join(FIXTURES, 'bomb.docx'))), 'word', out);
    expect(out.cut).toBe(false);
    expect(out.toString()).toHaveLength(1000);
    expect(store.text.length).toBe(out.length);
    expect(out.length).toBeGreaterThan(16 * MiB);
  });

  it('says so when a document asks for more memory than there is', async () => {
    const out = new TextBudget({ maxCharacters: 1000, maxHeldCharacters: 40, store: memoryStore() });
    await extractOfficeText(await openZip(await readFile(path.join(FIXTURES, 'sample.xlsx'))), 'excel', out);
    expect(out.cut).toBe(true);
    const read = await readChatAttachment({ bytes: await readFile(path.join(FIXTURES, 'sample.xlsx')), name: 'sample.xlsx', limits: LIMITS,
      out: new TextBudget({ maxCharacters: 1000, maxHeldCharacters: 40, store: memoryStore() }) });
    expect(read.note.incomplete).toBe(true);
  });

  it('reads the same from XML that arrives in pieces, wherever they break', async () => {
    const xml = '<?xml version="1.0"?><w:p w:val="a &amp; b > c"><w:t>one &lt;two&gt; &#9728;</w:t><!-- no --><w:br/><![CDATA[<raw>]]></w:p>';
    const read = async (source: string | AsyncIterable<string>) => {
      const seen: string[] = [];
      let text = '';
      await walkXml(source, token => {
        if (token.kind === 'text') { text += token.text; return; }
        seen.push(text, `${token.kind} ${token.name} ${token.kind === 'open' ? JSON.stringify(token.attrs) : ''}`);
        text = '';
      });
      return seen;
    };
    const whole = await read(xml);
    expect(whole).toContain('one <two> ☀');
    for (const size of [1, 2, 3, 7]) {
      const pieces = async function* () { for (let at = 0; at < xml.length; at += size) yield xml.slice(at, at + size); };
      await expect(read(pieces())).resolves.toEqual(whole);
    }
  });

  it('gives other requests a turn while walking a large XML part', async () => {
    const xml = `<r>${'<c>x</c>'.repeat(50_000)}</r>`;
    let otherWorkRan = false;
    setImmediate(() => { otherWorkRan = true; });
    let sawOtherWorkMidWalk = false;
    let tokens = 0;
    await walkXml(xml, () => {
      tokens++;
      if (tokens === 140_000) sawOtherWorkMidWalk = otherWorkRan;
    });
    expect(sawOtherWorkMidWalk).toBe(true);
  });

  it('walks a very long text run and a very long attribute value without a regular expression over them', async () => {
    const long = 'a'.repeat(32 * MiB);
    const xml = `<?xml version="1.0"?><!-- note --><w:p w:val="${long}" x='1'><w:t>${long}</w:t><w:br/><![CDATA[<raw>]]>&amp;</w:p><w:t>cut off`;
    const tokens: string[] = [];
    await walkXml(xml, token => {
      if (token.kind === 'open') tokens.push(`open ${token.name} ${Object.entries(token.attrs).map(([key, value]) => `${key}=${value.length}`).join(',')}${token.selfClosing ? ' /' : ''}`);
      else if (token.kind === 'close') tokens.push(`close ${token.name}`);
      else tokens.push(`text ${token.text.length > 100 ? token.text.length : token.text}`);
    });
    expect(tokens).toEqual([
      `open p val=${long.length},x=1`, 'open t ', `text ${long.length}`, 'close t', 'open br  /', 'close br', 'text <raw>', 'text &', 'close p',
      'open t ', 'text cut off',
    ]);
  });
});
