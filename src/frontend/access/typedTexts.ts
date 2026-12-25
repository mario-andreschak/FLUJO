"use client";

const TYPED = 'textarea, input[type="text"], input:not([type]), input[type="url"], input[type="email"], [contenteditable="true"]';

const fields = new Set<HTMLElement>();

const textIn = (field: HTMLElement) => (
  field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field.value : field.innerText
).trim();

function nameOf(field: HTMLElement): string | null | undefined {
  const label = field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement ? field.labels?.[0]?.textContent : undefined;
  return label ?? field.getAttribute('aria-label') ?? field.getAttribute('placeholder');
}

function remember({ target }: Event): void {
  fields.forEach((field) => { if (!field.isConnected) fields.delete(field); });
  if (target instanceof HTMLElement && target.matches(TYPED)) fields.add(target);
}

/** Remembers in which fields the person typed, until the returned function is called. */
export function rememberTyping(): () => void {
  document.addEventListener('input', remember, true);
  return () => {
    document.removeEventListener('input', remember, true);
    fields.clear();
  };
}

/** What the person typed on the page that is open, each text below the name of its field. */
export function typedText(): string {
  return [...fields].filter((field) => field.isConnected && textIn(field))
    .map((field) => [nameOf(field), textIn(field)].filter(Boolean).join('\n')).join('\n\n');
}
