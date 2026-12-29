"""Browser origins allowed to talk to this backend.

Kept out of config.py on purpose: the private overlay replaces that file whole
at Docker build time, and this list has to survive the swap.
"""

from urllib.parse import urlsplit

from app.core.config import settings

# Local Vite dev, the prod web origin, AND the Velxio Desktop Tauri origins.
# The desktop bundle runs from a non-http scheme so every fetch to velxio.dev
# is cross-origin and the browser blocks preflight unless we explicitly allow
# the Tauri scheme(s).
#
# Tauri origin per OS:
#   - macOS / Linux: `tauri://localhost`
#   - Windows:       `http://tauri.localhost`
#   - older Tauri:   `https://tauri.localhost`
# All three are listed so the desktop bundle works regardless of
# host OS or Tauri version.
ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://localhost:5174",
    "http://localhost:5175",
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    settings.FRONTEND_URL,
]


def is_allowed_origin(origin: str | None, host: str | None) -> bool:
    """Whether a WebSocket handshake comes from a page this server trusts.

    CORS does not cover WebSockets, so the route has to ask. A page is trusted
    when its origin is listed above or when it was served from the same host
    name. Only the name is compared: the bundled nginx forwards `Host $host`,
    which drops the port, so a page on localhost:3080 reaches us as `localhost`.
    """
    if not origin:
        return False
    if origin in {allowed.rstrip("/") for allowed in ALLOWED_ORIGINS}:
        return True
    if not host:
        return False
    try:
        page = urlsplit(origin)
        page_name = page.hostname
        server_name = urlsplit(f"//{host}").hostname
    except ValueError:
        return False
    return page.scheme in ("http", "https") and bool(page_name) and page_name == server_name
