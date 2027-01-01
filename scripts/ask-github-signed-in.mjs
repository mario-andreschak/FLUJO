/** Loaded before a played FLUJO starts. GitHub answers 60 questions an hour to an address that does not sign in, and the machines of our checks share addresses. */
const ask = globalThis.fetch;
const token = process.env.GITHUB_TOKEN;

if (token) globalThis.fetch = (address, options) => new URL(address?.url ?? address).origin === 'https://api.github.com'
  ? ask(address, { ...options, headers: { ...options?.headers, authorization: `Bearer ${token}` } })
  : ask(address, options);
