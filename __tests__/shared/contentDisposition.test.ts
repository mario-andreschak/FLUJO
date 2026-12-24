import { contentDisposition, contentDispositionFilename, storedFileHeaders } from '@/shared/contentDisposition';

describe('headers for a stored chat file', () => {
  it.each([
    'text/html', 'Text/HTML; charset=utf-8', 'application/xhtml+xml', 'image/svg+xml', 'text/xml', 'application/xml',
    'text/xsl', 'application/rss+xml', 'multipart/x-mixed-replace; boundary=x', 'text/plain, text/html',
    // Browsers read each of these as the type in front, or as one part of the list.
    'text/html x', 'text/html (x)', 'text/html(x)', 'text/html\tx', 'image/svg+xml x', 'application/xhtml+xml x',
    'text/xml x', 'text/xsl x', 'x, text/html y', 'text/plain; a=b, text/html', 'text/plain x', ' text/html',
    'message/rfc822', 'text/x-server-parsed-html', 'text/rdf', 'text', 'x/y',
  ])('downloads and sandboxes %j, because a browser may run scripts from it', type => {
    expect(storedFileHeaders(type, 'page')).toEqual({
      'Content-Type': type,
      'Content-Disposition': 'attachment; filename="page"',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
    });
  });

  it('sends a type that no header can carry as plain bytes', () => {
    for (const type of ['text/报告', 'text/html\r\nX-Evil: 1']) {
      expect(storedFileHeaders(type, 'file')['Content-Type']).toBe('application/octet-stream');
    }
  });

  it.each([
    'image/png', 'image/x-icon', 'application/pdf', 'text/plain; charset=utf-8', 'text/plain ;charset=utf-8', 'Text/Markdown', 'text/x-patch',
    'text/csv', 'application/json', 'application/x-ipynb+json', 'audio/mpeg', 'video/mp4', undefined,
  ])('opens %s in place', type => {
    expect(storedFileHeaders(type, 'file')).toEqual({
      'Content-Type': type ?? 'application/octet-stream',
      'Content-Disposition': 'inline; filename="file"',
      'X-Content-Type-Options': 'nosniff',
    });
  });
});

describe('Content-Disposition for any file name', () => {
  it('shows why a raw name failed: headers refuse characters outside Latin-1', () => {
    expect(() => new Headers({ 'Content-Disposition': 'inline; filename="报告.pdf"' })).toThrow();
  });

  it.each([
    ['报告.pdf', 'download.pdf'],
    ['отчет.pdf', 'download.pdf'],
    ['report-€.pdf', 'report-_.pdf'],
    ['café menu.txt', 'cafe menu.txt'],
    ['quote"and\\slash\r\n.txt', 'quote_and_slash__.txt'],
  ])('makes a valid header for %j that reads back as the real name', (name, fallback) => {
    const header = contentDisposition('inline', name);
    expect(() => new Headers({ 'Content-Disposition': header })).not.toThrow();
    expect(header).toContain(`filename="${fallback}"`);
    expect(header).toContain("filename*=UTF-8''");
    expect(contentDispositionFilename(header)).toBe(name);
  });

  it('keeps a plain ASCII name as one quoted filename', () => {
    expect(contentDisposition('attachment', 'flujo-backup.zip')).toBe('attachment; filename="flujo-backup.zip"');
    expect(contentDispositionFilename('attachment; filename="flujo-backup.zip"')).toBe('flujo-backup.zip');
    expect(contentDispositionFilename('attachment; filename=flujo-backup.zip')).toBe('flujo-backup.zip');
    expect(contentDispositionFilename(null)).toBeUndefined();
  });

  it('still names a file whose name holds half of a broken character', () => {
    const header = contentDisposition('inline', 'notes-\uD83D.txt');
    expect(() => new Headers({ 'Content-Disposition': header })).not.toThrow();
    expect(contentDispositionFilename(header)).toBe('notes-�.txt');
  });
});
