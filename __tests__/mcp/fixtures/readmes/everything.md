# Everything MCP Server
## Tools, Resources, Prompts, and Other Features
## Protocol versions
## Configuring `gzip-file-as-resource`
## Authentication (Streamable HTTP)
## Events webhook delivery
```shell
MCP_AUTH_TOKENS="alice:$(openssl rand -hex 32)" \
EVENTS_WEBHOOK_ALLOWED_ORIGINS=http://127.0.0.1:4000 \
npx @modelcontextprotocol/server-everything streamableHttp
```
## Requirements
## Usage with Claude Desktop (uses [stdio Transport](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#stdio))
```json
{
  "mcpServers": {
    "everything": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-everything"]
    }
  }
}
```
```json
{
  "mcpServers": {
    "everything": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "@modelcontextprotocol/server-everything"]
    }
  }
}
```
## Usage with VS Code
#### NPX
```json
{
  "servers": {
    "everything": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-everything"]
    }
  }
}
```
```json
{
  "servers": {
    "everything": {
      "command": "cmd",
      "args": ["/c", "npx", "-y", "@modelcontextprotocol/server-everything"]
    }
  }
}
```
## Run from source with [Streamable HTTP Transport](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports#streamable-http)
```shell
cd src/everything
npm install
npm run start:streamableHttp
```
## Running from source with [HTTP+SSE Transport](https://modelcontextprotocol.io/specification/2024-11-05/basic/transports#http-with-sse) (deprecated as of [2025-03-26](https://modelcontextprotocol.io/specification/2025-03-26/basic/transports))
```shell
cd src/everything
npm install
npm run start:sse
```
## Running as an installed package
### Install
```shell
npm install -g @modelcontextprotocol/server-everything@latest
```
### Run the default (stdio) server
```shell
npx @modelcontextprotocol/server-everything
```
### Or specify stdio explicitly
```shell
npx @modelcontextprotocol/server-everything stdio
```
### Run the streamable HTTP server
```shell
npx @modelcontextprotocol/server-everything streamableHttp
```
### Run the SSE server (deprecated, 2025-era clients only)
```shell
npx @modelcontextprotocol/server-everything sse
```
## Running with Docker
```shell
docker build -f src/everything/Dockerfile -t mcp/everything .
```
### Run over stdio (the default)
```shell
docker run -i --rm mcp/everything
```
### Run the Streamable HTTP server
```shell
docker run --rm -p 127.0.0.1:3001:3001 mcp/everything streamableHttp
```
## License
