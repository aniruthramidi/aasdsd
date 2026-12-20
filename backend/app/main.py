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
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import Cookie, FastAPI, HTTPException, Path as PathParam, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

try:  # load backend/.env if present (never committed)
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except Exception:
    pass

from .lyrics import fetch_lrclib, normalize_yt_lyrics
from .normalize import (normalize_album, normalize_artist, normalize_playlist,
                        normalize_search_result, normalize_song)

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
SESSION_COOKIE = "tunely_session"


# --------------------------------------------------------------------------- #
# Session / token store (server-side only, gitignored data dir)
# --------------------------------------------------------------------------- #
def default_data_dir() -> Path:
    """Where sessions.json lives.

    TUNELY_DATA_DIR wins; on Vercel (read-only FS except /tmp, and native
    FastAPI routing may bypass api/index.py which used to set this) default
    to /tmp. Note /tmp is ephemeral per instance: linking may not survive
    cold starts / instance hops until a real DB is used.
    """
    configured = os.getenv("TUNELY_DATA_DIR", "").strip()
    if configured:
        path = Path(configured).expanduser()
        return path if path.is_absolute() else BASE_DIR / path
    if os.getenv("VERCEL"):
        return Path(tempfile.gettempdir()) / "tunely-data"
    return BASE_DIR / "data"


class SessionStore:
    def __init__(self, data_dir: Path):
        self.dir = Path(data_dir)
        self.file = self.dir / "sessions.json"
        self.persistent = True
        self._data: dict[str, dict] = {}
        try:
            if self.file.exists():
                self._data = json.loads(self.file.read_text())
        except Exception:
            self._data = {}

    def _write(self) -> None:
        self.dir.mkdir(parents=True, exist_ok=True)
        tmp = self.file.with_suffix(".tmp")
        tmp.write_text(json.dumps(self._data))
        os.chmod(tmp, 0o600)
        tmp.replace(self.file)

    def _save(self) -> None:
        """Persist, never raise: a read-only data dir (Vercel) must not 500
        auth. Fall back to /tmp, then to in-memory-only for this instance."""
        try:
            self._write()
            self.persistent = True
            return
        except OSError:
            pass
        fallback = Path(tempfile.gettempdir()) / "tunely-data"
        if self.dir != fallback:
            self.dir, self.file = fallback, fallback / "sessions.json"
            try:
                self._write()
                self.persistent = True
                return
            except OSError:
                pass
        self.persistent = False  # keep serving from memory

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


def _redact(text: Any) -> str:
    """Strip configured credentials from upstream error text before it
    reaches a response (ytmusicapi errors can echo the request payload)."""
    out = str(text)
    for env in ("GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_ID"):
        value = os.getenv(env, "").strip()
        if value:
            out = out.replace(value, "[redacted]")
    return out[:500]


# Google device-flow errors that mean "fix the server OAuth client" (400,
# actionable by the operator) vs transient upstream failures (502).
_OAUTH_CONFIG_ERRORS = {"invalid_client", "unauthorized_client"}
_OAUTH_TERMINAL_ERRORS = {"access_denied", "expired_token", "invalid_grant"}


def oauth_http_error(error: Optional[str], description: Optional[str] = None) -> HTTPException:
    error = (error or "oauth_error").strip()
    detail = f" ({_redact(description)})" if description else ""
    if error in _OAUTH_CONFIG_ERRORS:
        return HTTPException(400,
            f"Google linking failed: {error}{detail}. The server's Google OAuth "
            "client was rejected — check GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET "
            "match a 'TVs and Limited Input devices' OAuth client and that the "
            "YouTube Data API v3 is enabled for its project.")
    if error in _OAUTH_TERMINAL_ERRORS:
        return HTTPException(400,
            f"Google linking failed: {error}{detail}. Start linking again via "
            "POST /api/auth/start.")
    return HTTPException(502, f"Google OAuth request failed: {error}{detail}.")


def call_oauth(fn: Callable[[], Any]) -> Any:
    """Run a ytmusicapi OAuth call, mapping failures to clear JSON errors.

    ytmusicapi only raises for HTTP 401; other Google errors come back as
    {"error": ...} dicts (handled by callers). Raised BadOAuthClient /
    UnauthorizedOAuthClient are the invalid_client / unauthorized_client
    cases. Never let these bubble up as a plain-text 500.
    """
    try:
        return fn()
    except HTTPException:
        raise
    except Exception as e:
        name = type(e).__name__
        message = _redact(e)
        if name == "BadOAuthClient" or "invalid_client" in message:
            raise oauth_http_error("invalid_client", message) from e
        if name == "UnauthorizedOAuthClient" or "unauthorized_client" in message:
            raise oauth_http_error("unauthorized_client", message) from e
        raise HTTPException(502, f"Google OAuth request failed: {message}") from e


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

    store = SessionStore(data_dir or default_data_dir())
    app.state.store = store
    app.state.public_client_factory: Callable[[], Any] = default_public_client
    app.state.authed_client_factory: Callable[[dict], Any] = default_authed_client
    app.state.oauth_factory: Callable[[], Any] = _oauth_credentials
    # Injectable for tests: (title, artist, album, duration_seconds) -> dict|None
    app.state.lrclib_fetcher: Callable[..., Any] = fetch_lrclib
    app.state._public_client = None

    def public_client():
        if app.state._public_client is None:
            app.state._public_client = app.state.public_client_factory()
        return app.state._public_client

    def session_id(response: Response, sid: Optional[str]) -> str:
        if not sid:
            sid = secrets.token_urlsafe(32)
            samesite = os.getenv("TUNELY_COOKIE_SAMESITE", "lax").strip().lower()
            if samesite not in ("lax", "strict", "none"):
                samesite = "lax"
            # Secure on Vercel/HTTPS deploys; plain http localhost must not
            # set it or browsers drop the cookie. SameSite=None requires it.
            secure = (os.getenv("TUNELY_COOKIE_SECURE", "").strip().lower()
                      in ("1", "true", "yes") or bool(os.getenv("VERCEL"))
                      or samesite == "none")
            response.set_cookie(SESSION_COOKIE, sid, httponly=True, path="/",
                                samesite=samesite, secure=secure,
                                max_age=60 * 60 * 24 * 30)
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
            raise HTTPException(502, f"YouTube Music request failed: {_redact(e)}") from e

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

    @app.get("/api/lyrics/{video_id}")
    def lyrics(video_id: str = PathParam(pattern=r"^[\w-]{1,64}$"),
               title: Optional[str] = Query(default=None, max_length=300),
               artist: Optional[str] = Query(default=None, max_length=300),
               album: Optional[str] = Query(default=None, max_length=300),
               durationSeconds: Optional[int] = Query(default=None, ge=1, le=36000)):
        """Lyrics for a track: YouTube Music first (timed when available),
        LRCLIB fallback by title/artist, else honest {available: false}.

        Pass title/artist (the app already has them) to make the LRCLIB
        fallback reliable; without them they're derived from the watch
        playlist when possible. Always 200 — unavailable is not an error.
        """
        client = public_client()
        watch_title, watch_artist = title, artist
        try:
            watch = client.get_watch_playlist(videoId=video_id, limit=1) or {}
            tracks = watch.get("tracks") or []
            track = next((t for t in tracks if t.get("videoId") == video_id),
                         tracks[0] if tracks else {})
            watch_title = watch_title or track.get("title")
            if not watch_artist:
                names = [a.get("name") for a in track.get("artists") or []
                         if isinstance(a, dict) and a.get("name")]
                watch_artist = ", ".join(names) or None
            browse_id = watch.get("lyrics")
            if browse_id:
                found = normalize_yt_lyrics(
                    client.get_lyrics(browse_id, timestamps=True))
                if found:
                    return {**found, "videoId": video_id,
                            "title": watch_title, "artist": watch_artist}
        except Exception:
            pass  # fall through to LRCLIB / unavailable
        if watch_title:
            try:
                found = app.state.lrclib_fetcher(watch_title, watch_artist,
                                                 album, durationSeconds)
            except Exception:
                found = None
            if found:
                return {**found, "videoId": video_id,
                        "title": watch_title, "artist": watch_artist}
        return {"available": False, "synced": False, "lyrics": None, "lines": [],
                "source": None, "videoId": video_id,
                "title": watch_title, "artist": watch_artist,
                "reason": "No lyrics found on YouTube Music or LRCLIB for this track."}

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

    def charts_playlist_id(client, country: str) -> Optional[str]:
        videos = (client.get_charts(country) or {}).get("videos") or []
        return next((v.get("playlistId") for v in videos
                     if isinstance(v, dict) and v.get("playlistId")), None)

    @app.get("/api/trending")
    def trending(country: str = "IN", limit: int = Query(default=20, ge=1, le=100)):
        """Real trending tracks: resolve the charts playlist into songs."""
        def load():
            client = public_client()
            playlist_id = charts_playlist_id(client, country)
            if not playlist_id:
                return {"country": country, "playlistId": None, "tracks": []}
            raw = client.get_playlist(playlist_id, limit=limit)
            return {"country": country, "playlistId": playlist_id,
                    "tracks": [normalize_song(t) for t in raw.get("tracks", [])[:limit]]}
        return guard(load)

    @app.get("/api/trending-playlist")
    def trending_playlist(country: str = "IN",
                          limit: int = Query(default=50, ge=1, le=200)):
        """The charts/trending playlist itself (metadata + tracks)."""
        def load():
            client = public_client()
            playlist_id = charts_playlist_id(client, country)
            if not playlist_id:
                return {"country": country, "playlist": None, "tracks": []}
            raw = client.get_playlist(playlist_id, limit=limit)
            playlist = normalize_playlist(raw, with_tracks=True)
            playlist["tracks"] = playlist["tracks"][:limit]
            return {"country": country, "playlist": playlist,
                    "tracks": playlist["tracks"]}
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

    @app.get("/api/movie-hits")
    def movie_hits(limit: int = Query(default=12, ge=1, le=50),
                   language: Optional[str] = Query(
                       default=None, pattern="^(bollywood|telugu|tamil)$")):
        """Real movie-hit albums/playlists for the current month, per
        language (Bollywood / Telugu / Tamil). Partial failures degrade to
        fewer sections; only a total upstream failure is a 502."""
        now = datetime.now(timezone.utc)
        month, year = now.strftime("%B"), now.year
        catalogues = [("Bollywood", f"bollywood movie hits {month} {year}"),
                      ("Telugu", f"telugu movie hits {month} {year}"),
                      ("Tamil", f"tamil movie hits {month} {year}")]
        if language:
            catalogues = [c for c in catalogues if c[0].lower() == language]

        def load():
            client = public_client()
            sections, albums, playlists = [], [], []
            seen_albums, seen_playlists, failures = set(), set(), 0
            for name, query in catalogues:
                section = {"language": name, "query": query,
                           "albums": [], "playlists": []}
                for kind, sink, seen in (("albums", albums, seen_albums),
                                         ("playlists", playlists, seen_playlists)):
                    try:
                        results = client.search(query, filter=kind, limit=limit) or []
                    except Exception:
                        failures += 1
                        continue
                    wanted = "album" if kind == "albums" else "playlist"
                    for item in results:
                        normalized = normalize_search_result(item)
                        if normalized.get("type") != wanted or not normalized.get("id"):
                            continue
                        section[kind].append(normalized)
                        if normalized["id"] not in seen:
                            seen.add(normalized["id"])
                            sink.append(normalized)
                sections.append(section)
            if failures and not albums and not playlists:
                raise RuntimeError("movie-hits search failed for every catalogue")
            return {"month": month, "year": year, "sections": sections,
                    "albums": albums[:limit * len(catalogues)],
                    "playlists": playlists[:limit * len(catalogues)]}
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
        creds = call_oauth(app.state.oauth_factory)
        if creds is None:
            raise HTTPException(503, "Google linking is not configured on the server. "
                "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET (see backend/README.md).")
        code = call_oauth(creds.get_code)
        # Google errors (invalid_client etc.) arrive as {"error": ...} dicts
        # with no device_code — indexing blindly was the live plain-text 500.
        if not isinstance(code, dict) or code.get("error") \
                or not code.get("device_code") or not code.get("user_code"):
            error = code.get("error") if isinstance(code, dict) else None
            description = code.get("error_description") if isinstance(code, dict) else None
            raise oauth_http_error(error or "invalid_response",
                                   description or "Google returned no device code")
        try:
            expires_in = int(code.get("expires_in", 1800))
            interval = int(code.get("interval", 5))
        except (TypeError, ValueError):
            expires_in, interval = 1800, 5
        store.update(sid, pending={"device_code": code["device_code"],
                                   "expires_at": time.time() + expires_in,
                                   "interval": interval})
        return {"userCode": code["user_code"],
                "verificationUrl": code.get("verification_url", "https://www.google.com/device"),
                "expiresIn": expires_in, "interval": interval,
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
        creds = call_oauth(app.state.oauth_factory)
        if creds is None:
            raise HTTPException(503, "Google linking is not configured on the server.")
        token = call_oauth(lambda: creds.token_from_code(pending["device_code"]))
        if not isinstance(token, dict) or not token.get("access_token"):
            error = token.get("error") if isinstance(token, dict) else None
            # Google returns authorization_pending / slow_down until approved
            if error in (None, "authorization_pending", "slow_down"):
                return {"linked": False, "status": error or "pending",
                        "retryAfterSeconds": pending.get("interval", 5)}
            if error in _OAUTH_TERMINAL_ERRORS or error in _OAUTH_CONFIG_ERRORS:
                store.update(tunely_session, pending=None)
            raise oauth_http_error(error, token.get("error_description"))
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
