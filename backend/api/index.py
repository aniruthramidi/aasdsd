
"""Vercel serverless entry point for the Tunely FastAPI backend."""

import os
import sys
from pathlib import Path
from urllib.parse import parse_qs

# Vercel filesystem is read-only except /tmp
os.environ.setdefault("TUNELY_DATA_DIR", "/tmp/tunely-data")

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.main import app as _fastapi_app  # noqa: E402
from app.routers.music import router as music_router  # noqa: E402


# Register Music API
_fastapi_app.include_router(music_router)


class _PathRestoreMiddleware:
    """Restore original paths from Vercel rewrites."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http" and scope.get("path") in (
            "/api/index",
            "/api/index.py"
        ):
            qs = parse_qs(scope.get("query_string", b"").decode())
            original = qs.pop("path", [None])[0]

            if original is not None:
                scope = dict(scope)
                scope["path"] = "/" + original.lstrip("/")
                scope["raw_path"] = scope["path"].encode()

                from urllib.parse import urlencode
                scope["query_string"] = urlencode(
                    qs, doseq=True
                ).encode()

        await self.inner(scope, receive, send)


app = _PathRestoreMiddleware(_fastapi_app)
