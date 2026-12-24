/** The fetch standard's own limit. */
const MOST_REDIRECTS = 20;

/**
 * Fetch for requests that carry a key in a header of their own, which fetch would hand to any server a redirect
 * names. Redirects at the same origin are followed; one to another origin becomes the answer and says where it led.
 */
export function sameOriginFetch(send: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (init?.redirect && init.redirect !== 'follow') return send(input, init);
    const options: RequestInit = { ...init, redirect: 'manual' };
    let url = new URL(input instanceof Request ? input.url : input);
    let response = await send(input, options);
    for (let hops = 0; hops < MOST_REDIRECTS; hops += 1) {
      const location = response.headers.get('location');
      if (!location || (response.status !== 307 && response.status !== 308)) return response;
      const target = new URL(location, url);
      await response.body?.cancel();
      if (target.origin !== url.origin) {
        const message = `This address sends requests on to ${target.origin}. Enter that address in the AI model: FLUJO does not send a key to another address by itself.`;
        return Response.json({ error: { message } }, { status: response.status });
      }
      url = target;
      response = await send(target, options);
    }
    return response;
  };
}
