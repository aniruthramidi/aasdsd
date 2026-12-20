"""Vercel serverless entry point for the Tunely FastAPI backend."""
import os
import sys
from pathlib import Path

# Vercel's filesystem is read-only except /tmp; sessions live there
# (ephemeral: YouTube linking may not persist across cold starts).
os.environ.setdefault("TUNELY_DATA_DIR", "/tmp/tunely-data")

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.main import app  # noqa: E402,F401
