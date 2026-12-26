/**
 * Curated MCP servers shown in the ServerModal's "Spotlight" tab.
 *
 * Each entry is either a bare registry URL or a SpotlightSource with curated
 * defaults. The URL points into the official MCP Registry, in one of three forms:
 *  - exact version:
 *    https://registry.modelcontextprotocol.io/v0.1/servers/<url-encoded name>/versions/<version>
 *  - version-less (versions list; resolved to the latest available version):
 *    https://registry.modelcontextprotocol.io/v0.1/servers/<url-encoded name>/versions
 *    (the plain /servers/<url-encoded name> form works too)
 *  - search (first result wins):
 *    https://registry.modelcontextprotocol.io/?q=<url-encoded name>
 *
 * The registry records behind these URLs are fetched once at FLUJO startup
 * (and via the Spotlight tab's Refresh button) and cached in
 * db/spotlight_servers.json — the tab itself never hits the registry.
 */

export interface SpotlightSource {
  /** Registry URL (same three accepted forms as before) */
  url: string;
  /**
   * Env-var defaults applied on top of the registry record at install time.
   * Plain, non-secret values only — these ship in code and are visible in the
   * repo. Secrets must keep going through the existing isSecret env flow.
   */
  env?: Record<string, string>;
  /**
   * Exact remote URL corrections for this source only. Applied to fresh and
   * cached records without changing their transport or declared headers.
   */
  remoteUrlOverrides?: Record<string, string>;
}

/**
 * What most people look for comes first. Every one comes from the maker of the service it uses, except the
 * Office apps. src/frontend/components/mcp/page/add/recommended.ts has the words for them.
 */
export const SPOTLIGHT_SERVERS: (string | SpotlightSource)[] = [
  // Gmail, Outlook and calendars. The servers of Google and Microsoft themselves ask for a cloud project or a company account.
  'https://registry.modelcontextprotocol.io/v0.1/servers/com.zapier%2Fmcp/versions',
  // Web search + page fetch (offers both a local npm package and a remote endpoint)
  'https://registry.modelcontextprotocol.io/?q=ai.keenable%2Fweb-search',
  'https://registry.modelcontextprotocol.io/v0.1/servers/com.notion%2Fmcp/versions',
  {
    url: 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.dosev-ai%2Fmcp-office-word/versions/',
    env: { WORD_ALLOWLIST_ROOTS: '.', WORD_ENABLE_WRITE: 'true' }
  },
  {
    url: 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.dosev-ai%2Fmcp-office-excel/versions/',
    env: { EXCEL_ALLOWLIST_ROOTS: '.', EXCEL_ENABLE_WRITE: 'true' }
  },
  {
    url: 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.dosev-ai%2Fmcp-office-powerpoint/versions/',
    env: { PPT_ALLOWLIST_ROOTS: '.', PPT_ENABLE_WRITE: 'true' }
  },
  'https://registry.modelcontextprotocol.io/v0.1/servers/net.todoist%2Fmcp/versions',
  'https://registry.modelcontextprotocol.io/v0.1/servers/com.evernote%2Fmcp/versions',
  'https://registry.modelcontextprotocol.io/v0.1/servers/com.canva.mcp%2Fmcp/versions',
  // Web search + page fetch (remote)
  {
    url: 'https://registry.modelcontextprotocol.io/v0.1/servers/ai.parallel%2Fsearch-mcp/versions',
    // The registry still lists an endpoint that rejects anonymous requests.
    remoteUrlOverrides: {
      'https://search-mcp.parallel.ai/mcp': 'https://search.parallel.ai/mcp'
    }
  },
  {
    url: 'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.microsoft%2Fplaywright-mcp/versions',
    // Playwright MCP defaults to Chromium, which needs a separate browser
    // download; Edge ships with Windows, so default to it for a
    // friction-free one-click install. Editable after install.
    env: { PLAYWRIGHT_MCP_BROWSER: 'msedge' }
  },
  'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.mario-andreschak%2Fmcp-vscode/versions',
  'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.mario-andreschak%2Fmcp-cad-studio/versions',
  'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.mario-andreschak%2Fmcp-audio-studio/versions',
  'https://registry.modelcontextprotocol.io/v0.1/servers/io.github.mario-andreschak%2Fmcp-abap-adt/versions',
];

/** Bare-string entries are shorthand for { url } — normalize for consumers. */
export function normalizeSpotlightSource(source: string | SpotlightSource): SpotlightSource {
  return typeof source === 'string' ? { url: source } : source;
}
