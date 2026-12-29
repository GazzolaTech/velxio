"""
Velxio MCP Server — HTTP/SSE entry point

Run this script to start the MCP server using the SSE transport, which is
compatible with HTTP-based MCP clients (e.g. web applications, Cursor IDE).

The SSE server runs on port 8002 by default (separate from the main FastAPI
backend on port 8001) to avoid Starlette version conflicts.

Usage:
    python mcp_sse_server.py [--port 8002] [--host 127.0.0.1]
                             [--allowed-host NAME ...]

The server has no authentication, so it listens on this machine only. Pass
--host to expose it, and only on a network where every client is trusted.
Requests are accepted only when addressed to a known host name (protection
against DNS rebinding), so name the address the clients use:

    python mcp_sse_server.py --host 0.0.0.0 --allowed-host 192.168.1.20

MCP client configuration (SSE transport):
    {
      "mcpServers": {
        "velxio": {
          "url": "http://localhost:8002/sse"
        }
      }
    }
"""

import sys
import argparse
import ipaddress
from pathlib import Path

import uvicorn

# Ensure the backend package is importable when run as a script
sys.path.insert(0, str(Path(__file__).parent))

from app.mcp.server import mcp  # noqa: E402

LOOPBACK = ("127.0.0.1", "localhost", "[::1]")


def host_name(value: str) -> str:
    """A host as it appears in a Host header, with or without a port."""
    value = value.strip().lower()
    try:
        if ipaddress.ip_address(value).version == 6:
            return f"[{value}]"
    except ValueError:
        pass  # a name, or an address that carries a port
    if not value or any(c in "*/@?#," or c.isspace() for c in value):
        raise argparse.ArgumentTypeError("expected a host name or address, optionally with :port")
    return value


def restrict_hosts(host: str, allowed: list[str]) -> bool:
    """Accept only loopback, the address bound to and the names given.

    Has to run before mcp.sse_app(), which reads the setting. False when the
    installed mcp (before 1.10) has no such protection.
    """
    try:
        from mcp.server.transport_security import TransportSecuritySettings
    except ImportError:
        return False

    names = [*LOOPBACK, *allowed]
    if host not in ("", "0.0.0.0", "::"):
        names.append(host_name(host))
    hosts: list[str] = []
    for name in dict.fromkeys(names):
        hosts.append(name)
        if not name.rpartition(":")[2].isdecimal():
            hosts.append(f"{name}:*")  # no port given: any port
    mcp.settings.transport_security = TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=hosts,
        allowed_origins=[f"{scheme}://{h}" for h in hosts for scheme in ("http", "https")],
    )
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Velxio MCP SSE Server")
    parser.add_argument("--host", default="127.0.0.1", help="Host to bind to")
    parser.add_argument("--port", type=int, default=8002, help="Port to listen on")
    parser.add_argument(
        "--allowed-host",
        action="append",
        default=[],
        type=host_name,
        metavar="NAME",
        help="Host name or address clients use to reach this server (repeatable)",
    )
    args = parser.parse_args()

    protected = restrict_hosts(args.host, args.allowed_host)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        if not protected:
            parser.error("--host outside this machine needs mcp 1.10 or newer")
        if args.host in ("", "0.0.0.0", "::") and not args.allowed_host:
            print("Warning: without --allowed-host, only clients that use localhost are accepted")

    print(f"Starting Velxio MCP SSE server on {args.host}:{args.port}")
    print(f"SSE endpoint: http://{args.host}:{args.port}/sse")
    print(f"Tools: compile_project, run_project, import_wokwi_json, export_wokwi_json,")
    print(f"       create_circuit, update_circuit, generate_code_files,")
    print(f"       sim_load, sim_control, sim_read, sim_act")

    sse_app = mcp.sse_app()
    uvicorn.run(sse_app, host=args.host, port=args.port)
