# Time MCP Server
### Available Tools
### Protocol versions
### Results and errors
## Installation
### Using uv (recommended)
```bash
uvx mcp-server-time
```
### Using PIP
```bash
pip install mcp-server-time
```
```bash
python -m mcp_server_time
```
## Configuration
### Configure for Claude.app
```json
{
  "mcpServers": {
    "time": {
      "command": "uvx",
      "args": ["mcp-server-time"]
    }
  }
}
```
```json
{
  "mcpServers": {
    "time": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-e", "LOCAL_TIMEZONE", "mcp/time"]
    }
  }
}
```
```json
{
  "mcpServers": {
    "time": {
      "command": "python",
      "args": ["-m", "mcp_server_time"]
    }
  }
}
```
### Configure for Zed
```json
{
  "context_servers": {
    "mcp-server-time": {
      "command": "uvx",
      "args": ["mcp-server-time"]
    }
  }
}
```
```json
{
  "context_servers": {
    "mcp-server-time": {
      "command": "python",
      "args": ["-m", "mcp_server_time"]
    }
  }
}
```
### Configure for VS Code
```json
{
  "mcp": {
    "servers": {
      "time": {
        "command": "uvx",
        "args": ["mcp-server-time"]
      }
    }
  }
}
```
```json
{
  "mcp": {
    "servers": {
      "time": {
        "command": "docker",
        "args": ["run", "-i", "--rm", "mcp/time"]
      }
    }
  }
}
```
### Configure for Zencoder
```json
{
    "command": "uvx",
    "args": ["mcp-server-time"]
  }
```
### Customization - System Timezone
```json
{
  "command": "python",
  "args": ["-m", "mcp_server_time", "--local-timezone=America/New_York"]
}
```
## Streamable HTTP
```sh
uvx mcp-server-time --transport streamable-http
```
```json
{
  "mcpServers": {
    "time": { "type": "http", "url": "http://127.0.0.1:3001/mcp" }
  }
}
```
## Example Interactions
```json
{
  "name": "get_current_time",
  "arguments": {
    "timezone": "Europe/Warsaw"
  }
}
```
```json
{
  "timezone": "Europe/Warsaw",
  "datetime": "2024-01-01T13:00:00+01:00",
  "day_of_week": "Monday",
  "is_dst": false
}
```
```json
{
  "name": "convert_time",
  "arguments": {
    "source_timezone": "America/New_York",
    "time": "16:30",
    "target_timezone": "Asia/Tokyo"
  }
}
```
```json
{
  "source": {
    "timezone": "America/New_York",
    "datetime": "2024-01-01T16:30:00-05:00",
    "day_of_week": "Monday",
    "is_dst": false
  },
  "target": {
    "timezone": "Asia/Tokyo",
    "datetime": "2024-01-02T06:30:00+09:00",
    "day_of_week": "Tuesday",
    "is_dst": false
  },
  "time_difference": "+14.0h",
  "later_occurrence": null
}
```
```json
{
  "name": "convert_time",
  "arguments": {
    "source_timezone": "America/New_York",
    "time": "09:30",
    "target_timezone": "Europe/London",
    "date": "2027-03-15"
  }
}
```
```json
{
  "source": {
    "timezone": "America/New_York",
    "datetime": "2027-03-15T09:30:00-04:00",
    "day_of_week": "Monday",
    "is_dst": true
  },
  "target": {
    "timezone": "Europe/London",
    "datetime": "2027-03-15T13:30:00+00:00",
    "day_of_week": "Monday",
    "is_dst": false
  },
  "time_difference": "+4.0h",
  "later_occurrence": null
}
```
```json
{
  "name": "get_time_ago",
  "arguments": {
    "timezone": "Europe/Warsaw",
    "hours_ago": 2,
    "minutes_ago": 30
  }
}
```
```json
{
  "timezone": "Europe/Warsaw",
  "datetime": "2024-01-01T10:30:00+01:00",
  "day_of_week": "Monday",
  "is_dst": false
}
```
## Debugging
```bash
npx @modelcontextprotocol/inspector uvx mcp-server-time
```
```bash
cd path/to/servers/src/time
npx @modelcontextprotocol/inspector uv run mcp-server-time
```
## Examples of Questions for Claude
## Development
```bash
cd src/time
uv run pytest
```
```bash
cd src/time
uv run --frozen pytest --cov --cov-report=term-missing --cov-report=json
```
## Build
```bash
cd src/time
docker build -t mcp/time .
```
## Contributing
## License
