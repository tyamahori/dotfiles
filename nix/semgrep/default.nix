pkgs:
# Semgrep still imports FastMCP, which MCP 2.x removed.
pkgs.semgrep.override { mcp = pkgs.python3Packages.mcp_1; }
