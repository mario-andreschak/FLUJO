import { getDataDir } from '@/utils/paths';
import { terminalText } from '../../bin/terminal-texts.mjs';

function browserAddress(): string {
  const configured = process.env.FLUJO_BROWSER_URL?.trim()
    || process.env.FLUJO_BASE_URL?.trim();
  const fallbackPort = /^\d+$/.test(process.env.FLUJO_PORT?.trim() || '')
    ? process.env.FLUJO_PORT!.trim()
    : '4200';
  try {
    const url = new URL(configured || `http://localhost:${fallbackPort}`);
    if (['127.0.0.1', '[::1]', '::1', '0.0.0.0', '[::]', '::'].includes(url.hostname)) {
      url.hostname = 'localhost';
    }
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return `http://localhost:${fallbackPort}`;
  }
}

/** How to open FLUJO, said in the terminal once it can be opened. Only a window that somebody sees can be left open. */
export function tellHowToOpen(): void {
  // On Windows this is the title of the window, where Next.js writes its own name.
  if (process.platform === 'win32') process.title = 'FLUJO';
  console.info([
    terminalText('open', { url: browserAddress() }),
    terminalText('data', { folder: getDataDir() }),
    ...(process.stdout.isTTY ? [terminalText('leaveOpen')] : []),
  ].join('\n'));
}
