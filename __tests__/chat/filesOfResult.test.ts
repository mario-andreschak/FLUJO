jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { readFilesOfResult } from '@/backend/services/chatAttachments/filesOfResult';
import { readAttachment } from '@/backend/services/chatAttachments/readAttachment';
import { splitToolResultMedia } from '@/backend/services/runResources/toolResultMedia';
import { buildApiContent } from '@/shared/chatAttachments/apiContent';
import { addApp, chatInFolder, restartKeepingFiles, startApps, type ChatInFolder } from '../helpers/chatInFolder';

const EXAMPLES = path.join(process.cwd(), '__tests__', 'fixtures', 'chat-attachments');

startApps();

let chat: ChatInFolder;
beforeAll(async () => {
  chat = await chatInFolder('reads-files');
  await Promise.all((await fs.readdir(EXAMPLES)).filter(name => name.startsWith('sample.') || name.startsWith('scanned.') || name.startsWith('legacy.'))
    .map(async name => chat.write(name, await fs.readFile(path.join(EXAMPLES, name)))));
});

afterAll(restartKeepingFiles);

const textsIn = ({ content }: CallToolResult) => content.flatMap(item => item.type === 'text' ? [item.text] : []);
const reads = (name: string) => chat.answers('filesystem', 'read_file', { path: chat.at(name) });

async function asAdded(name: string): Promise<string> {
  const { size } = await fs.stat(chat.at(name));
  const { attachment } = await readAttachment({ id: name, name, path: chat.at(name), size });
  return buildApiContent({ id: '1', role: 'user', content: '', timestamp: 0, attachments: [attachment] }) as string;
}

describe('a file an AI reads from the folder', () => {
  it.each(['sample.docx', 'sample.xlsx', 'sample.pptx', 'sample.odt', 'sample.ods', 'sample.odp', 'sample.zip', 'sample.tar.gz', 'legacy.doc', 'legacy.xls', 'legacy.ppt'])(
    'reads %s exactly as when it is added to a message', async name => {
      expect(textsIn(await reads(name))).toContainEqual(await asAdded(name));
    });

  it('reads the text of a PDF, and never its bytes', async () => {
    const answer = await reads('sample.pdf');
    expect(textsIn(answer).at(-1)).toMatch(/^\[PDF "sample\.pdf" \(2 pages\)\. FLUJO sent its text:\]\n## Page 1\nQuarterly garden report\nTomatoes did well/);
    const { textResult } = splitToolResultMedia(answer);
    expect(JSON.stringify(textResult)).not.toMatch(/%PDF|JVBERi/);
    expect(JSON.stringify(textResult)).toContain('[application/pdf ~');
  });

  it('shows a scanned PDF as pictures of its pages', async () => {
    const answer = await reads('scanned.pdf');
    expect(textsIn(answer).at(-2)).toContain('PDF "scanned.pdf" (1 page) has no text layer (it may be a scan). FLUJO sent pictures of page 1.');
    expect(answer.content.at(-1)).toMatchObject({ type: 'image', mimeType: expect.stringMatching(/^image\/(png|jpeg)$/) });
  });

  it.each(['sample.bmp', 'sample.tiff', 'sample.heic'])('turns %s into a picture every AI that sees takes', async name => {
    expect((await reads(name)).content.filter(item => item.type === 'image').map(item => 'mimeType' in item && item.mimeType)).toEqual(['image/png']);
  });

  it('names a file that is no text with its kind and size', async () => {
    const { size } = await fs.stat(chat.at('sample.bin'));
    expect(textsIn(await reads('sample.bin')).at(-1)).toBe(`[Attached file "sample.bin" (File, ${size} B): not sent; it is no text, and FLUJO cannot read this kind of file]`);
  });

  it('says the same to who prefers the structured answer, and is not read twice by the next FLUJO', async () => {
    const passedOn = await chat.answers('filesystem', 'read_file', { path: chat.at('sample.docx') }, 'relay');
    expect(passedOn.structuredContent).toMatchObject({ size: expect.any(Number), content: await asAdded('sample.docx') });
    const there = await readFilesOfResult(passedOn, { isPassedOn: false });
    expect(there.content).toEqual(passedOn.content);
    expect(there.structuredContent).toBeUndefined();
  });

  it('reads what any other app hands over as a file too', async () => {
    const blob = (await fs.readFile(path.join(EXAMPLES, 'sample.pdf'))).toString('base64');
    addApp('mail', { attachment: async () => ({ content: [{ type: 'resource', resource: { uri: 'mail://7/Rechnung%20Mai.pdf', mimeType: 'application/pdf', blob } }] }) });
    expect(textsIn(await chat.answers('mail', 'attachment', {})).at(-1)).toContain('[PDF "Rechnung Mai.pdf" (2 pages). FLUJO sent its text:]\n## Page 1\nQuarterly garden report');
  });
});
