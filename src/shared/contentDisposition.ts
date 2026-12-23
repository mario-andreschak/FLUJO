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

const MARKUP_TYPE = /^(?:text\/(?:html|xml|xsl)|application\/xml|multipart\/.+|.+\+xml)$/;

/** Web pages, SVG and other markup can run scripts when a browser tab opens them. */
function canRunScripts(mimeType: string): boolean {
  return mimeType.toLowerCase().split(/[;,]/).some(part => MARKUP_TYPE.test(part.trim()));
}

/**
 * Headers for a stored chat file, which a model or tool may have written. A file
 * that can run scripts would act as FLUJO in its own tab, so it is downloaded and
 * sandboxed; everything else (pictures, PDF, text) opens in place.
 */
export function storedFileHeaders(mimeType: string | undefined, filename: string): Record<string, string> {
  const type = mimeType || 'application/octet-stream';
  const active = canRunScripts(type);
  return {
    'Content-Type': type,
    'Content-Disposition': contentDisposition(active ? 'attachment' : 'inline', filename),
    'X-Content-Type-Options': 'nosniff',
    ...(active ? { 'Content-Security-Policy': 'sandbox' } : {}),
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
