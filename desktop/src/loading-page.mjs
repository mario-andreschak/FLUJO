// What the window shows until FLUJO answers. One self-contained page without scripts.
const escape = (text) => text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);

export function loadingPage({ title, detail, icon, language = 'en' }) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html>
<html lang="${escape(language)}"><head><meta charset="utf-8"><title>FLUJO</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
  :root { color-scheme: light dark; --page: #f5f7f9; --text: #16323f; --muted: #5a7180; --line: #2f8fae; }
  @media (prefers-color-scheme: dark) { :root { --page: #121a1f; --text: #e6f1f5; --muted: #93a9b5; --line: #8fd3e3; } }
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-content: center; justify-items: center; gap: 12px; background: var(--page); color: var(--text);
    font: 16px/1.5 system-ui, "Segoe UI", sans-serif; text-align: center; padding: 24px; box-sizing: border-box; }
  img { width: 112px; height: 112px; }
  h1 { font-size: 20px; font-weight: 600; margin: 12px 0 0; }
  p { margin: 0; color: var(--muted); max-width: 40ch; }
  i { display: block; width: 180px; height: 3px; border-radius: 2px; margin-top: 12px; overflow: hidden; background: color-mix(in srgb, var(--line) 25%, transparent); }
  i::after { content: ""; display: block; width: 40%; height: 100%; border-radius: 2px; background: var(--line); animation: go 1.4s ease-in-out infinite alternate; }
  @keyframes go { from { transform: translateX(0); } to { transform: translateX(150%); } }
  @media (prefers-reduced-motion: reduce) { i::after { animation: none; width: 100%; } }
</style></head>
<body><img alt="" src="${icon}"><h1 role="status">${escape(title)}</h1><p>${escape(detail)}</p><i></i></body></html>`)}`;
}
