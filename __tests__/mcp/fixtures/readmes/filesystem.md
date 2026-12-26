# Filesystem MCP Server
## Features
## Directory Access Control
### Method 1: Command-line Arguments (Recommended)
```bash
mcp-server-filesystem /path/to/dir1 /path/to/dir2
```
### Read-only Mode
```bash
mcp-server-filesystem --read-only /path/to/dir1 /path/to/dir2
```
#### Read-only directories
```bash
mcp-server-filesystem --read-only-dir /path/to/reference /path/to/workspace
```
### Confirming deletions
```bash
mcp-server-filesystem --allow-unconfirmed-delete /path/to/dir1
```
### Method 2: MCP Roots (Deprecated, 2025-era clients only)
#### Confining Roots to the command-line directories
```bash
mcp-server-filesystem --confine-roots /path/to/dir1 /path/to/dir2
```
### How It Works
     ```
     Effective allowed directories (from the client's Roots, which replaced the command-line directories):
       /Users/username/project
     ```
## API
### Resources
### Tools
### Slow and very large trees
### Tool annotations (MCP hints)
## Requirements
## Streamable HTTP
```sh
npx -y @modelcontextprotocol/server-filesystem --transport streamable-http /Users/username/Desktop
```
```json
{
  "mcpServers": {
    "filesystem": { "type": "http", "url": "http://127.0.0.1:3001/mcp" }
  }
}
```
## Usage with Claude Desktop
### Docker
```json
{
  "mcpServers": {
    "filesystem": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "--mount",
        "type=bind,src=/Users/username/Desktop,dst=/projects/Desktop",
        "--mount",
        "type=bind,src=/path/to/other/allowed/dir,dst=/projects/other/allowed/dir,ro",
        "--mount",
        "type=bind,src=/path/to/file.txt,dst=/projects/path/to/file.txt",
        "mcp/filesystem",
        "/projects"
      ]
    }
  }
}
```
### NPX
```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "/Users/username/Desktop",
        "/path/to/other/allowed/dir"
      ]
    }
  }
}
```
```json
{
  "mcpServers": {
    "filesystem": {
      "command": "cmd",
      "args": [
        "/c",
        "npx",
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "/Users/username/Desktop",
        "/path/to/other/allowed/dir"
      ]
    }
  }
}
```
## Usage with VS Code
### Docker
```json
{
  "servers": {
    "filesystem": {
      "command": "docker",
      "args": [
        "run",
        "-i",
        "--rm",
        "--mount",
        "type=bind,src=${workspaceFolder},dst=/projects/workspace",
        "mcp/filesystem",
        "/projects"
      ]
    }
  }
}
```
### NPX
```json
{
  "servers": {
    "filesystem": {
      "command": "npx",
      "args": [
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "${workspaceFolder}"
      ]
    }
  }
}
```
```json
{
  "servers": {
    "filesystem": {
      "command": "cmd",
      "args": [
        "/c",
        "npx",
        "-y",
        "@modelcontextprotocol/server-filesystem",
        "${workspaceFolder}"
      ]
    }
  }
}
```
## Build
```bash
docker build -t mcp/filesystem -f src/filesystem/Dockerfile .
```
## License
