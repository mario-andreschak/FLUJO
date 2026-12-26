# Fetch MCP Server
### Available Tools
### Prompts
### Errors
### Response size
### Content negotiation
### Protocol versions
## Installation
### Using uv (recommended)
### Using PIP
```
pip install mcp-server-fetch
```
```
python -m mcp_server_fetch
```
## Configuration
### Configure for Claude.app
```json
{
  "mcpServers": {
    "fetch": {
      "command": "uvx",
      "args": ["mcp-server-fetch"]
    }
  }
}
```
```json
{
  "mcpServers": {
    "fetch": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "mcp/fetch"]
    }
  }
}
```
```json
{
  "mcpServers": {
    "fetch": {
      "command": "python",
      "args": ["-m", "mcp_server_fetch"]
    }
  }
}
```
### Configure for VS Code
```json
{
  "mcp": {
    "servers": {
      "fetch": {
        "command": "uvx",
        "args": ["mcp-server-fetch"]
      }
    }
  }
}
```
```json
{
  "mcp": {
    "servers": {
      "fetch": {
        "command": "docker",
        "args": ["run", "-i", "--rm", "mcp/fetch"]
      }
    }
  }
}
```
### Customization - robots.txt
### Customization - Private addresses
### Customization - Allowed hosts
```json
{
  "mcpServers": {
    "fetch": {
      "command": "uvx",
      "args": ["mcp-server-fetch", "--allowed-hosts", "docs.python.org", "*.wikipedia.org"]
    }
  }
}
```
### Customization - User-agent
```
ModelContextProtocol/1.0 (Autonomous; +https://github.com/modelcontextprotocol/servers)
```
```
ModelContextProtocol/1.0 (User-Specified; +https://github.com/modelcontextprotocol/servers)
```
### Customization - Timeout
### Customization - Proxy
### Customization - Concurrent extractions
```json
{
  "mcpServers": {
    "fetch": {
      "command": "uvx",
      "args": ["mcp-server-fetch", "--max-concurrent-extractions", "2"]
    }
  }
}
```
### Customization - HTML extraction
```bash
cd "$(python -c "import os, readabilipy; print(os.path.join(os.path.dirname(readabilipy.__file__), 'javascript'))")"
npm install --no-audit --no-fund
```
## Streamable HTTP
```sh
uvx mcp-server-fetch --transport streamable-http
```
```json
{
  "mcpServers": {
    "fetch": { "type": "http", "url": "http://127.0.0.1:3001/mcp" }
  }
}
```
## Windows Configuration
```json
{
  "mcpServers": {
    "fetch": {
      "command": "uvx",
      "args": ["mcp-server-fetch"],
      "env": {
        "PYTHONIOENCODING": "utf-8"
      }
    }
  }
}
```
```json
{
  "mcpServers": {
    "fetch": {
      "command": "python",
      "args": ["-m", "mcp_server_fetch"],
      "env": {
        "PYTHONIOENCODING": "utf-8"
      }
    }
  }
}
```
## Debugging
```
npx @modelcontextprotocol/inspector uvx mcp-server-fetch
```
```
cd path/to/servers/src/fetch
npx @modelcontextprotocol/inspector uv run mcp-server-fetch
```
## Development
```
uv sync --frozen --all-extras --dev
uv run --frozen pytest
```
```
uv run --frozen pytest --cov --cov-report=term-missing --cov-report=json
```
## Contributing
## License
