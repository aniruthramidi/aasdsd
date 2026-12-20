"""Tunely backend: ytmusicapi (sigma67/ytmusicapi) behind a small REST API.

Public search/details need no API key. Library access needs the user to link
their Google/YouTube account via the OAuth *device flow* that ytmusicapi
supports: the backend asks Google for a user code, the user approves at
google.com/device, the backend polls and stores the resulting token
server-side (never sent to the client). Requires GOOGLE_CLIENT_ID /
GOOGLE_CLIENT_SECRET env vars; without them, auth endpoints return a clear
503 and public endpoints keep working.
"""
from __future__ import annotations

import json
import os
import secrets
import time
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import Cookie, FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

try:  # load backend/.env if present (never committed)
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except Exception:
    pass

from .normalize import (normalize_album, normalize_artist, normalize_playlist,
                        normalize_search_result, normalize_song)

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
SESSION_COOKIE = "tunely_session"


# --------------------------------------------------------------------------- #
# Session / token store (server-side only, gitignored data dir)
# --------------------------------------------------------------------------- #
class SessionStore:
    def __init__(self, data_dir: Path):
        self.dir = data_dir
        self.file = data_dir / "sessions.json"
        self._data: dict[str, dict] = {}
        if self.file.exists():
            try:
                self._data = json.loads(self.file.read_text())
            except Exception:
                self._data = {}

    def _save(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._data))
        os.chmod(tmp, 0o600)
        tmp.replace(self.file)

    def get(self, sid: str) -> dict:
        return self._data.setdefault(sid, {})

    def update(self, sid: str, **kw: Any) -> dict:
        rec = self.get(sid)
        rec.update(kw)
        self._save()
        return rec

    def clear_token(self, sid: str) -> None:
        rec = self.get(sid)
        rec.pop("token", None)
        rec.pop("pending", None)
        self._save()


# --------------------------------------------------------------------------- #
# Client factories (injectable for tests)
# --------------------------------------------------------------------------- #
def _oauth_credentials():
    cid = os.getenv("GOOGLE_CLIENT_ID", "").strip()
    secret = os.getenv("GOOGLE_CLIENT_SECRET", "").strip()
    if not cid or not secret:
        return None
    from ytmusicapi.auth.oauth import OAuthCredentials
    return OAuthCredentials(cid, secret)


def default_public_client():
    from ytmusicapi import YTMusic
    return YTMusic()


def default_authed_client(token: dict):
    from ytmusicapi import YTMusic
    return YTMusic(auth=token, oauth_credentials=_oauth_credentials())


def auth_configured() -> bool:
    return bool(os.getenv("GOOGLE_CLIENT_ID", "").strip()
                and os.getenv("GOOGLE_CLIENT_SECRET", "").strip())


# --------------------------------------------------------------------------- #
# Request bodies
# --------------------------------------------------------------------------- #
class CreatePlaylistBody(BaseModel):
    title: str = Field(min_length=1, max_length=150)
    description: str = ""
    privacy: str = "PRIVATE"  # PRIVATE | PUBLIC | UNLISTED
    videoIds: list[str] = []


class PlaylistItemsBody(BaseModel):
    videoIds: list[str] = []
    # for removal, ytmusicapi needs setVideoId too
    items: list[dict] = []


class LikeBody(BaseModel):
    rating: str = "LIKE"  # LIKE | DISLIKE | INDIFFERENT


# --------------------------------------------------------------------------- #
# App
# --------------------------------------------------------------------------- #
def create_app(data_dir: Optional[Path] = None) -> FastAPI:
    app = FastAPI(title="Tunely API", version="1.0.0",
                  description="YouTube Music via ytmusicapi for the Tunely app.")
    origins = [o.strip() for o in os.getenv(
        "TUNELY_CORS_ORIGINS",
        "http://localhost:8081,http://localhost:19006,http://127.0.0.1:8000").split(",") if o.strip()]
    app.add_middleware(CORSMiddleware, allow_origins=origins,
                       allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

    store = SessionStore(data_dir or Path(os.getenv("TUNELY_DATA_DIR", BASE_DIR / "data")))
    app.state.store = store
    app.state.public_client_factory: Callable[[], Any] = default_public_client
    app.state.authed_client_factory: Callable[[dict], Any] = default_authed_client
    app.state.oauth_factory: Callable[[], Any] = _oauth_credentials
    app.state._public_client = None

    def public_client():
        if app.state._public_client is None:
            app.state._public_client = app.state.public_client_factory()
        return app.state._public_client

    def session_id(response: Response, sid: Optional[str]) -> str:
        if not sid:
            sid = secrets.token_urlsafe(32)
            response.set_cookie(SESSION_COOKIE, sid, httponly=True,
                                samesite="lax", max_age=60 * 60 * 24 * 30)
        return sid

    def authed_client(sid: Optional[str]):
        if not sid:
            raise HTTPException(401, "Not linked. Start Google linking via POST /api/auth/start.")
        rec = store.get(sid)
        token = rec.get("token")
        if not token:
            raise HTTPException(401, "YouTube account not linked yet. POST /api/auth/start, "
                                     "approve the code, then POST /api/auth/poll.")
        return app.state.authed_client_factory(token)

    def guard(fn):
        try:
            return fn()
        except HTTPException:
            raise
        except Exception as e:  # upstream YouTube / ytmusicapi errors
            raise HTTPException(502, f"YouTube Music request failed: {e}") from e

    # ------------------------------- meta -------------------------------- #
    @app.get("/api/health")
    def health():
        return {"ok": True, "service": "tunely-backend",
                "authConfigured": auth_configured(),
                "publicSearch": "no API key required (ytmusicapi)"}

    @app.get("/")
    def index():
        page = STATIC_DIR / "index.html"
        if page.exists():
            return FileResponse(page)
        return {"ok": True, "docs": "/docs", "health": "/api/health"}

    # ------------------------------ public ------------------------------- #
    @app.get("/api/search")
    def search(q: str = Query(min_length=1),
               filter: Optional[str] = Query(default=None,
                   pattern="^(songs|videos|albums|artists|playlists)$"),
               limit: int = Query(default=20, ge=1, le=100)):
        results = guard(lambda: public_client().search(q, filter=filter, limit=limit))
        return {"query": q, "filter": filter,
                "results": [normalize_search_result(r) for r in results]}

    @app.get("/api/songs/{video_id}")
    def song(video_id: str):
        raw = guard(lambda: public_client().get_song(video_id))
        details = raw.get("videoDetails", raw)
        out = normalize_song({**details, "videoId": details.get("videoId", video_id),
                              "thumbnails": details.get("thumbnail", {}).get("thumbnails", [])})
        out["durationSeconds"] = int(details["lengthSeconds"]) if details.get("lengthSeconds") else out["durationSeconds"]
        out["durationMs"] = out["durationSeconds"] * 1000 if out["durationSeconds"] else None
        out["viewCount"] = details.get("viewCount")
        return out

    @app.get("/api/albums/{browse_id}")
    def album(browse_id: str):
        return normalize_album(guard(lambda: public_client().get_album(browse_id)))

    @app.get("/api/artists/{channel_id}")
    def artist(channel_id: str):
        raw = guard(lambda: public_client().get_artist(channel_id))
        out = normalize_artist(raw)
        out["description"] = raw.get("description")
        songs = (raw.get("songs") or {}).get("results") or []
        out["topSongs"] = [normalize_song(s) for s in songs]
        albums = (raw.get("albums") or {}).get("results") or []
        out["albums"] = [normalize_album(a) for a in albums]
        return out

    @app.get("/api/playlists/{playlist_id}")
    def playlist(playlist_id: str, limit: int = Query(default=100, ge=1, le=500)):
        raw = guard(lambda: public_client().get_playlist(playlist_id, limit=limit))
        return normalize_playlist(raw, with_tracks=True)

    @app.get("/api/charts")
    def charts(country: str = "ZZ"):
        return guard(lambda: public_client().get_charts(country))

    @app.get("/api/trending")
    def trending(country: str = "IN", limit: int = Query(default=20, ge=1, le=100)):
        """Real trending tracks: resolve the charts playlist into songs."""
        def load():
            client = public_client()
            charts_raw = client.get_charts(country)
            videos = charts_raw.get("videos") or []
            playlist_id = next((v.get("playlistId") for v in videos
                                if isinstance(v, dict) and v.get("playlistId")), None)
            if not playlist_id:
                return {"country": country, "tracks": []}
            raw = client.get_playlist(playlist_id, limit=limit)
            return {"country": country,
                    "tracks": [normalize_song(t) for t in raw.get("tracks", [])[:limit]]}
        return guard(load)

    @app.get("/api/featured-albums")
    def featured_albums(limit: int = Query(default=20, ge=1, le=50)):
        """Real albums for Home/Search/Library.

        ytmusicapi has no get_new_releases in this version, so aggregate
        album search across popular catalogues, dedupe, newest first.
        """
        queries = ["bollywood hits", "arijit singh", "punjabi hits",
                   "tamil hits", "telugu hits", "english pop hits"]
        def load():
            client = public_client()
            seen, albums = set(), []
            for q in queries:
                for item in client.search(q, filter="albums", limit=10) or []:
                    album = normalize_album(item)
                    if album["id"] and album["id"] not in seen:
                        seen.add(album["id"])
                        albums.append(album)
            def year_key(a):
                try:
                    return int(a.get("year") or 0)
                except (TypeError, ValueError):
                    return 0
            albums.sort(key=year_key, reverse=True)
            return {"albums": albums[:limit]}
        return guard(load)

    # ------------------------------- auth -------------------------------- #
    @app.get("/api/auth/status")
    def auth_status(response: Response,
                    tunely_session: Optional[str] = Cookie(default=None)):
        sid = session_id(response, tunely_session)
        rec = store.get(sid)
        return {"authConfigured": auth_configured(),
                "linked": bool(rec.get("token")),
                "pending": bool(rec.get("pending"))}

    @app.post("/api/auth/start")
    def auth_start(response: Response,
                   tunely_session: Optional[str] = Cookie(default=None)):
        if not auth_configured():
            raise HTTPException(503, "Google linking is not configured on the server. "
                "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env "
                "(see backend/README.md). Public search works without it.")
        sid = session_id(response, tunely_session)
        creds = app.state.oauth_factory()
        code = guard(lambda: creds.get_code())
        store.update(sid, pending={"device_code": code["device_code"],
                                   "expires_at": time.time() + int(code.get("expires_in", 1800)),
                                   "interval": int(code.get("interval", 5))})
        return {"userCode": code.get("user_code"),
                "verificationUrl": code.get("verification_url", "https://www.google.com/device"),
                "expiresIn": code.get("expires_in"), "interval": code.get("interval", 5),
                "next": "Open verificationUrl, enter userCode, approve, then POST /api/auth/poll."}

    @app.post("/api/auth/poll")
    def auth_poll(tunely_session: Optional[str] = Cookie(default=None)):
        if not tunely_session:
            raise HTTPException(401, "No session. POST /api/auth/start first.")
        rec = store.get(tunely_session)
        if rec.get("token"):
            return {"linked": True, "status": "already-linked"}
        pending = rec.get("pending")
        if not pending:
            raise HTTPException(400, "No linking in progress. POST /api/auth/start first.")
        if time.time() > pending.get("expires_at", 0):
            store.update(tunely_session, pending=None)
            raise HTTPException(410, "Code expired. POST /api/auth/start again.")
        creds = app.state.oauth_factory()
        if creds is None:
            raise HTTPException(503, "Google linking is not configured on the server.")
        token = guard(lambda: creds.token_from_code(pending["device_code"]))
        if not token or not token.get("access_token"):
            # Google returns e.g. {"error": "authorization_pending"} until approved
            return {"linked": False, "status": (token or {}).get("error", "pending"),
                    "retryAfterSeconds": pending.get("interval", 5)}
        token.setdefault("expires_at", int(time.time()) + int(token.get("expires_in", 3600)))
        store.update(tunely_session, token=token, pending=None)
        return {"linked": True, "status": "linked"}

    @app.post("/api/auth/logout")
    def auth_logout(tunely_session: Optional[str] = Cookie(default=None)):
        if tunely_session:
            store.clear_token(tunely_session)
        return {"linked": False}

    # ------------------------------ library ------------------------------ #
    @app.get("/api/library/playlists")
    def library_playlists(limit: int = Query(default=50, ge=1, le=200),
                          tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_playlists(limit=limit))
        return {"playlists": [normalize_playlist(p) for p in raw]}

    @app.get("/api/library/liked")
    def library_liked(limit: int = Query(default=100, ge=1, le=500),
                      tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_liked_songs(limit=limit))
        tracks = raw.get("tracks", []) if isinstance(raw, dict) else raw
        return {"tracks": [normalize_song(t) for t in tracks]}

    @app.get("/api/library/songs")
    def library_songs(limit: int = Query(default=50, ge=1, le=500),
                      tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_songs(limit=limit))
        return {"tracks": [normalize_song(t) for t in raw]}

    @app.get("/api/library/albums")
    def library_albums(limit: int = Query(default=50, ge=1, le=200),
                       tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_albums(limit=limit))
        return {"albums": [normalize_album(a) for a in raw]}

    @app.get("/api/library/artists")
    def library_artists(limit: int = Query(default=50, ge=1, le=200),
                        tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_artists(limit=limit))
        return {"artists": [normalize_artist(a) for a in raw]}

    @app.get("/api/library/history")
    def library_history(tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_history())
        return {"tracks": [normalize_song(t) for t in raw]}

    @app.post("/api/library/playlists", status_code=201)
    def create_playlist(body: CreatePlaylistBody,
                        tunely_session: Optional[str] = Cookie(default=None)):
        if body.privacy not in ("PRIVATE", "PUBLIC", "UNLISTED"):
            raise HTTPException(422, "privacy must be PRIVATE, PUBLIC or UNLISTED")
        client = authed_client(tunely_session)
        result = guard(lambda: client.create_playlist(
            body.title, body.description, privacy_status=body.privacy,
            video_ids=body.videoIds or None))
        playlist_id = result if isinstance(result, str) else (
            result.get("playlistId") or result.get("id") if isinstance(result, dict) else None)
        return {"id": playlist_id, "title": body.title, "privacy": body.privacy,
                "raw": result if not isinstance(result, str) else None}

    @app.post("/api/library/playlists/{playlist_id}/items")
    def add_items(playlist_id: str, body: PlaylistItemsBody,
                  tunely_session: Optional[str] = Cookie(default=None)):
        if not body.videoIds:
            raise HTTPException(422, "videoIds is required")
        client = authed_client(tunely_session)
        result = guard(lambda: client.add_playlist_items(playlist_id, body.videoIds))
        return {"ok": True, "playlistId": playlist_id, "added": body.videoIds, "raw": result}

    @app.delete("/api/library/playlists/{playlist_id}/items")
    def remove_items(playlist_id: str, body: PlaylistItemsBody,
                     tunely_session: Optional[str] = Cookie(default=None)):
        videos = body.items or [{"videoId": v} for v in body.videoIds]
        if not videos:
            raise HTTPException(422, "Provide items [{videoId, setVideoId}] (setVideoId from playlist tracks)")
        client = authed_client(tunely_session)
        result = guard(lambda: client.remove_playlist_items(playlist_id, videos))
        return {"ok": True, "playlistId": playlist_id, "removed": videos, "raw": result}

    @app.post("/api/library/songs/{video_id}/like")
    def like_song(video_id: str, body: LikeBody = LikeBody(),
                  tunely_session: Optional[str] = Cookie(default=None)):
        if body.rating not in ("LIKE", "DISLIKE", "INDIFFERENT"):
            raise HTTPException(422, "rating must be LIKE, DISLIKE or INDIFFERENT")
        client = authed_client(tunely_session)
        from ytmusicapi.models.content.enums import LikeStatus
        result = guard(lambda: client.rate_song(video_id, LikeStatus[body.rating]))
        return {"ok": True, "videoId": video_id, "rating": body.rating, "raw": result}

    @app.post("/api/library/playlists/{playlist_id}/like")
    def like_playlist(playlist_id: str, body: LikeBody = LikeBody(),
                      tunely_session: Optional[str] = Cookie(default=None)):
        if body.rating not in ("LIKE", "DISLIKE", "INDIFFERENT"):
            raise HTTPException(422, "rating must be LIKE, DISLIKE or INDIFFERENT")
        client = authed_client(tunely_session)
        from ytmusicapi.models.content.enums import LikeStatus
        result = guard(lambda: client.rate_playlist(playlist_id, LikeStatus[body.rating]))
        return {"ok": True, "playlistId": playlist_id, "rating": body.rating, "raw": result}

    return app


app = create_app()
