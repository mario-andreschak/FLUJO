/** Behind all style files of the page, where React would put it too. */
function putIn(href: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const file = document.createElement('link');
    file.rel = 'stylesheet';
    file.dataset.precedence = 'next';
    file.href = href;
    file.onload = () => resolve();
    file.onerror = () => {
      file.remove();
      reject(new Error(`${href} did not load`));
    };
    const last = [...document.querySelectorAll('link[rel="stylesheet"][data-precedence="next"]')].at(-1);
    if (last) last.after(file);
    else document.head.append(file);
  });
}

/**
 * Webpack asks Next for the style file of a late part. Next hands it to React, and React holds back every change of the
 * page until the file is there: on a slow line the page stands still, and letters typed meanwhile are lost. This way
 * only the part waits.
 */
export function letOnlyThePartWait(): void {
  if ('_N_E_STYLE_LOAD' in globalThis) globalThis._N_E_STYLE_LOAD = putIn;
}
