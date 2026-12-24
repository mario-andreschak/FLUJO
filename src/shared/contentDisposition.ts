/**
 * `Content-Disposition` for a download or preview (RFC 6266). HTTP headers
 * carry only Latin-1, so a name such as `报告.pdf`, `отчет.pdf` or
 * `report-€.pdf` goes in `filename*=UTF-8''…` (RFC 5987), next to an ASCII
 * `filename` for clients that read only that one.
 */
export function contentDisposition(kind: 'inline' | 'attachment', filename: string): string {
  const fallback = asciiFilename(filename);
  if (fallback === filename) return `${kind}; filename="${fallback}"`;
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeExtValue(filename)}`;
}

/**
 * Types no browser runs scripts from. The whole value has to match: browsers end a type at a space or
 * a bracket and may pick any part of a list, so `text/html x` and `text/plain, text/html` are web pages.
 */
const OPENS_IN_PLACE = new RegExp(
  '^(?:(?:image|audio|video)/[\\w.-]+'
  + '|application/(?:pdf|json|jsonl|x-ndjson|geo\\+json|x-ipynb\\+json|x-subrip|octet-stream)'
  + '|text/(?:plain|markdown|x-markdown|x-rst|x-patch|csv|tab-separated-values|css|javascript|yaml|vtt|calendar|vcard))'
  + '[ \\t]*(?:;[^,]*)?$', 'i');

/**
 * Headers for a stored chat file, which a model or tool may have written and named
 * any type. A web page or SVG would act as FLUJO in its own tab, so only pictures,
 * PDF, sound, video and text open in place; everything else is downloaded and sandboxed.
 */
export function storedFileHeaders(mimeType: string | undefined, filename: string): Record<string, string> {
  const type = mimeType && /^[\x20-\x7e\t]+$/.test(mimeType) ? mimeType : 'application/octet-stream';
  const opens = OPENS_IN_PLACE.test(type);
  return {
    'Content-Type': type,
    'Content-Disposition': contentDisposition(opens ? 'inline' : 'attachment', filename),
    'X-Content-Type-Options': 'nosniff',
    ...(opens ? {} : { 'Content-Security-Policy': 'sandbox' }),
  };
}

/** The file name a `Content-Disposition` header names, preferring the UTF-8 one. */
export function contentDispositionFilename(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      // A malformed extended name falls back to the plain one below.
    }
  }
  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header);
  if (quoted) return quoted[1].replace(/\\(.)/g, '$1');
  const bare = /filename\s*=\s*([^;\s]+)/i.exec(header);
  return bare?.[1];
}

function asciiFilename(filename: string): string {
  const ascii = filename
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_')
    .trim();
  const extension = extensionOf(ascii);
  return /[A-Za-z0-9]/.test(ascii.slice(0, ascii.length - extension.length)) ? ascii : `download${extension}`;
}

function extensionOf(filename: string): string {
  const match = /\.[A-Za-z0-9]{1,8}$/.exec(filename);
  return match ? match[0] : '';
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function encodeExtValue(value: string): string {
  return encodeURIComponent(value.replace(LONE_SURROGATE, '�')).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}
