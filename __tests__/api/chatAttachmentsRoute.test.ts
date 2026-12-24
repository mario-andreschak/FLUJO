import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { NextRequest } from 'next/server';

const loadItemMock = jest.fn();

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => null }));
jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: <T,>(handler: T): T => handler,
}));
jest.mock('@/utils/storage/backend', () => ({
  loadItem: (...args: unknown[]) => loadItemMock(...args),
}));

import { GET, POST } from '@/app/api/chat/attachments/route';
import { receiveUpload } from '@/backend/services/uploads';

async function upload(name: string, bytes: Uint8Array, type = ''): Promise<NextRequest> {
  const id = randomUUID();
  await receiveUpload(id, new Response(new Uint8Array(bytes)).body);
  const query = new URLSearchParams({ upload: id, name, type });
  return new Request(`http://localhost:4200/api/chat/attachments?${query.toString()}`, { method: 'POST' }) as unknown as NextRequest;
}

describe('/api/chat/attachments (#1224)', () => {
  beforeEach(() => {
    loadItemMock.mockReset().mockResolvedValue(undefined);
  });

  it('reports the limits in force and this computer\'s defaults', async () => {
    loadItemMock.mockResolvedValue({ speech: { enabled: true }, chatAttachments: { maxTextCharacters: 5000 } });
    const response = await GET();
    const body = await response.json();
    expect(body.limits).toMatchObject({ maxTextCharacters: 5000 });
    expect(body.defaults.maxInlineBytes).toBeGreaterThan(0);
  });

  it('extracts the text of an uploaded document', async () => {
    const bytes = await readFile(path.join(process.cwd(), '__tests__', 'fixtures', 'chat-attachments', 'sample.docx'));
    const response = await POST(await upload('sample.docx', bytes));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.kind).toBe('text');
    expect(body.note).toEqual({ code: 'text-extracted', values: { format: 'Word document' } });
    expect(body.text).toContain('# Garden plan');
  });

  it('keeps a file that needs more memory than is free now, instead of refusing it', async () => {
    jest.spyOn(os, 'freemem').mockReturnValue(100);
    const response = await POST(await upload('big.zip', new Uint8Array(1000)));
    await expect(response.json()).resolves.toEqual({
      kind: 'note', note: { code: 'too-large' }, stored: { uploadId: expect.any(String) },
    });
    jest.restoreAllMocks();
  });

  it('keeps working with defaults when the settings cannot be read', async () => {
    loadItemMock.mockRejectedValue(new Error('locked'));
    const response = await POST(await upload('notes.bin', new Uint8Array([0, 1, 2, 3])));
    await expect(response.json()).resolves.toMatchObject({ kind: 'note', note: { code: 'name-only' } });
  });
});
