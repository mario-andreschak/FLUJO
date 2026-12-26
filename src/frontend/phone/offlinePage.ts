interface OfflineWords {
  language: string;
  title: string;
  text: string;
}

const COLOURS = { system: 'light dark', light: 'light', dark: 'dark' };
export type OfflineLook = keyof typeof COLOURS;

const escaped = (text: string): string => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** The page a phone shows while FLUJO cannot be reached. It needs nothing else and goes on by itself. */
export const offlinePage = ({ language, title, text }: OfflineWords, look: OfflineLook): string => `<!doctype html>
<html lang="${escaped(language)}" style="color-scheme: ${COLOURS[look]}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>FLUJO</title>
<style>
body { display: grid; place-content: center; min-height: 100dvh; margin: 0; padding: 24px; box-sizing: border-box; text-align: center;
  font: 16px/1.5 system-ui, sans-serif; color: light-dark(#1c1d26, #ececf1); background: light-dark(#ffffff, #12131a); }
h1 { margin: 0 0 8px; font-size: 20px; }
p { max-width: 36ch; margin: 0; opacity: .75; }
</style>
<h1>${escaped(title)}</h1>
<p role="status">${escaped(text)}</p>
<script>
const tryAgain = async () => {
  const answer = await fetch('/icons/message-96.png', { method: 'HEAD', cache: 'no-store' }).catch(() => undefined);
  if (answer?.ok) location.reload();
};
setInterval(() => { if (!document.hidden) tryAgain(); }, 3000);
addEventListener('online', tryAgain);
document.addEventListener('visibilitychange', tryAgain);
</script>
`;
