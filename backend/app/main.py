"""Tunely backend: Verome-API primary, ytmusicapi fallback, Discord OAuth.

Public search/details go to a Verome-API instance first
(VEROME_API_URL, default https://verome-api.deno.dev; see app/verome.py)
and fall back to ytmusicapi (sigma67/ytmusicapi) when Verome fails or
returns nothing usable. Lyrics chain: Verome -> LRCLIB -> LrcApi
(api.lrc.cx) -> YouTube Music timed lyrics.

Discord linking (OAuth2 ``identify``) + presence payloads live in
app/discord.py (DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET /
DISCORD_REDIRECT_URI env; clear 503 when unconfigured).

MusicBrainz metadata (search / lookups / best-effort enrich) lives in
app/musicbrainz.py; no key needed, rate-limited + cached upstream.

Optional Spotify23 RapidAPI metadata/search/lyrics (app/spotify23.py,
RAPIDAPI_KEY env; disabled with a clear 503/status when absent).
Download/stream endpoints are never used.

Optional MusicAPI.ai AI song generation (app/musicapi.py,
MUSICAPI_KEY env; /api/generate/* disabled with a clear 503/status
when absent, and nothing is called upstream without the key).

TIDAL (app/tidal.py, tidalapi): user links own account via device
OAuth; metadata search/playlists/favorites only, deep links out to
TIDAL, never stream URLs. /api/tidal/*.

Free Music (app/free_music.py): CC/public-domain full audio from
Openverse, Internet Archive, ccMixter, Freesound (FREESOUND_API_KEY)
and Musopen (via Archive), plus optional licensed Napster/7digital
search/preview when partnership keys are set. /api/free-music/*.

DEPRECATED: Google/YouTube account linking (/api/auth/*, /api/library/*)
is kept working for now but the app no longer uses it; do not build on it.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional

from fastapi import Body, Cookie, FastAPI, HTTPException, Path as PathParam, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

try:  # load backend/.env if present (never committed)
    from dotenv import load_dotenv
    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
except Exception:
    pass

from .discord import (DiscordError, build_presence, default_discord_client,
                      discord_configured, public_user)
from .free_music import FreeMusicError, default_free_music_client
from .lyrics import fetch_lrclib, fetch_lrcapi, normalize_yt_lyrics
from .musicapi import (MAX_PROMPT_LENGTH, MAX_TAGS_LENGTH, MAX_TITLE_LENGTH,
                       MusicAPIError, MusicAPINotConfigured,
                       default_musicapi_client, musicapi_configured)
from .musicbrainz import MusicBrainzError, default_musicbrainz_client
from .spotify23 import (Spotify23Error, Spotify23NotConfigured,
                        default_spotify23_client, spotify23_configured)
from .tidal import (TidalError, TidalNotConfigured, TidalNotLinked,
                    default_tidal_client, tidal_available)
from .verome import default_verome_client, verome_base_url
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
    for env in ("GOOGLE_CLIENT_SECRET", "GOOGLE_CLIENT_ID", "MUSICAPI_KEY"):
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


class GenerateBody(BaseModel):
    # prompt is a song description, or the lyrics when customMode is
    # true / title+tags are both given (see app/musicapi.py).
    prompt: str = Field(min_length=1, max_length=MAX_PROMPT_LENGTH)
    tags: Optional[str] = Field(default=None, max_length=MAX_TAGS_LENGTH)
    title: Optional[str] = Field(default=None, max_length=MAX_TITLE_LENGTH)
    customMode: Optional[bool] = None
    mv: Optional[str] = None  # sonic-v3-5|v4|v4-5|v4-5-plus|v5 (default v5)


# --------------------------------------------------------------------------- #
# Official artist albums (featured-albums / movie-hits)
# --------------------------------------------------------------------------- #
# Album search still surfaces compilations and random uploads. Only keep
# albums that look like an official artist release: an artist with an id,
# and a title free of compilation / re-upload keywords.
EXCLUDED_ALBUM_TITLE_KEYWORDS = (
    "best", "collection", "jukebox", "non-stop", "nonstop", "non stop",
    "lofi", "lo-fi", "lo fi", "slowed", "remix", "cover", "mashup",
    "top 100", "hits of", "romantic songs", "sad love", "viral", "dj",
    "instrumental karaoke",
)
_EXCLUDED_TITLE_RE = re.compile(
    r"\b(?:" + "|".join(re.escape(k) for k in EXCLUDED_ALBUM_TITLE_KEYWORDS) + r")\b",
    re.IGNORECASE)

# language (lowercase) -> search terms for that catalogue. Unknown languages
# fall back to the language name itself.
LANGUAGE_QUERY_TERMS = {
    "bollywood": "bollywood movie",
    "hindi": "hindi movie",
    "telugu": "telugu movie",
    "tamil": "tamil movie",
    "malayalam": "malayalam movie",
    "kannada": "kannada movie",
    "bengali": "bengali movie",
    "marathi": "marathi movie",
    "gujarati": "gujarati movie",
    "punjabi": "punjabi",
    "english": "english pop",
    "korean": "k-pop",
    "spanish": "spanish pop",
}
_MAX_PERSONALIZED = 10  # cap languages/artists per request (one search each)


def parse_csv_param(value: Optional[str]) -> list[str]:
    """'Telugu, tamil ,Telugu' -> ['Telugu', 'tamil'] (deduped, capped)."""
    out, seen = [], set()
    for part in (value or "").split(","):
        name = " ".join(part.split())[:80].strip()
        if name and name.lower() not in seen:
            seen.add(name.lower())
            out.append(name)
            if len(out) >= _MAX_PERSONALIZED:
                break
    return out


def language_album_query(language: str, *, movie: bool = False,
                         month: Optional[str] = None,
                         year: Optional[int] = None) -> str:
    """Map a language to an album-search query, e.g. telugu ->
    'telugu movie album' (featured) / 'telugu movie album December 2026'
    (movie-hits)."""
    key = language.strip().lower()
    terms = LANGUAGE_QUERY_TERMS.get(key, key)
    if movie and "movie" not in terms:
        terms = f"{terms} movie"
    query = f"{terms} album"
    if month and year:
        query = f"{query} {month} {year}"
    return query


def is_official_artist_album(album: dict) -> bool:
    """True for a normalized album with an id, a clean title, and at least
    one artist carrying an id (compilations / 'Various Artists' uploads
    typically have no artist id)."""
    if album.get("type") != "album" or not album.get("id"):
        return False
    title = (album.get("title") or "").strip()
    if not title or _EXCLUDED_TITLE_RE.search(title):
        return False
    return any(isinstance(a, dict) and a.get("id")
               for a in album.get("artists") or [])


def official_album(item: Any) -> Optional[dict]:
    """Normalize a raw ytmusicapi search item, or None if it is not an
    official artist album."""
    if not isinstance(item, dict):
        return None
    album = normalize_search_result(item)
    return album if is_official_artist_album(album) else None


def _title_key(title: Optional[str]) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (title or "").lower()).strip()


def collect_official_albums(client, sources: list[dict],
                            per_query_limit: int) -> tuple[list[dict], list[dict]]:
    """Search filter='albums' for each source query, keep only official
    artist albums, dedupe by id and by title across all sources.

    Each source is {"language": str|None, "artist": str|None, "query": str};
    returns (sections, albums) where a section mirrors its source plus its
    own deduped "albums" (and an always-empty "playlists" for shape
    compatibility), and the flat album list is deduped by id/title across
    all sources. Partial search failures degrade to fewer albums; if
    every search fails, raises so the caller can 502.
    """
    sections, albums = [], []
    seen_ids, seen_titles = set(), set()
    failures = successes = 0
    for source in sources:
        section = {**source, "albums": [], "playlists": []}
        try:
            results = client.search(source["query"], filter="albums",
                                    limit=per_query_limit) or []
        except Exception:
            failures += 1
            sections.append(section)
            continue
        successes += 1
        section_ids, section_titles = set(), set()
        for item in results:
            album = official_album(item)
            if album is None:
                continue
            title_key = _title_key(album.get("title"))
            if album["id"] in section_ids or (title_key and title_key in section_titles):
                continue
            section_ids.add(album["id"])
            if title_key:
                section_titles.add(title_key)
            section["albums"].append(album)
            if album["id"] not in seen_ids and (not title_key or title_key not in seen_titles):
                seen_ids.add(album["id"])
                if title_key:
                    seen_titles.add(title_key)
                albums.append(album)
        sections.append(section)
    if failures and not successes:
        raise RuntimeError("album search failed for every query")
    return sections, albums


def personalized_sources(languages: list[str], artists: list[str], *,
                         movie: bool = False, month: Optional[str] = None,
                         year: Optional[int] = None) -> list[dict]:
    """One search source per language (mapped query terms) and per artist
    ('<artist> album')."""
    sources = [{"language": lang.title(), "artist": None,
                "query": language_album_query(lang, movie=movie,
                                              month=month, year=year)}
               for lang in languages]
    sources += [{"language": None, "artist": name, "query": f"{name} album"}
                for name in artists]
    return sources


class VeromeSearchAdapter:
    """Adapt VeromeClient.search to the raw-search interface
    collect_official_albums expects. Verome results are already
    normalized; normalize_search_result passes that shape through."""

    def __init__(self, verome):
        self._verome = verome

    def search(self, q, filter=None, limit=20):
        return self._verome.search(q, filter=filter, limit=limit)


# --------------------------------------------------------------------------- #
# App
# --------------------------------------------------------------------------- #
def create_app(data_dir: Optional[Path] = None) -> FastAPI:
    app = FastAPI(title="Tunely API", version="1.0.0",
                  description="YouTube Music via ytmusicapi for the Tunely app.")
    origins = [o.strip() for o in os.getenv(
  "TUNELY_CORS_ORIGINS",
  "http://localhost:3000,http://127.0.0.1:3000,http://localhost:8081,http://localhost:19006,http://127.0.0.1:8000").split(",") if o.strip()]

    app.add_middleware(CORSMiddleware, allow_origins=origins,
                       allow_credentials=True, allow_methods=["*"], allow_headers=["*"])

    store = SessionStore(data_dir or default_data_dir())
    app.state.store = store
    app.state.public_client_factory: Callable[[], Any] = default_public_client
    app.state.authed_client_factory: Callable[[dict], Any] = default_authed_client
    app.state.oauth_factory: Callable[[], Any] = _oauth_credentials
    # Injectable for tests: (title, artist, album, duration_seconds) -> dict|None
    app.state.lrclib_fetcher: Callable[..., Any] = fetch_lrclib
    app.state.lrcapi_fetcher: Callable[..., Any] = fetch_lrcapi
    # Injectable for tests; factory may return None to disable Verome.
    app.state.verome_client_factory: Callable[[], Any] = default_verome_client
    app.state.discord_client_factory: Callable[[], Any] = default_discord_client
    # Injectable for tests; default is a shared singleton (cache + the
    # global MusicBrainz rate limiter must survive across requests).
    app.state.musicbrainz_client_factory: Callable[[], Any] = \
        default_musicbrainz_client
    # Injectable for tests; singleton keeps the Spotify23 TTL cache.
    app.state.spotify23_client_factory: Callable[[], Any] = \
        default_spotify23_client
    # Injectable for tests; default reads MUSICAPI_KEY per call and
    # never calls upstream when it is absent.
    app.state.musicapi_client_factory: Callable[[], Any] = \
        default_musicapi_client
    # Injectable for tests; singleton keeps the Free Music TTL cache.
    app.state.free_music_client_factory: Callable[[], Any] = \
        default_free_music_client
    # Injectable for tests; singleton keeps TIDAL pending-login/session.
    app.state.tidal_client_factory: Callable[[], Any] = \
        default_tidal_client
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

    def verome_client():
        try:
            return app.state.verome_client_factory()
        except Exception:
            return None

    def try_verome(fn):
        """Verome result, or None (disabled/failed/empty) -> caller falls
        back to ytmusicapi. Never raises."""
        client = verome_client()
        if client is None:
            return None
        try:
            return fn(client)
        except Exception:
            return None

    def guard(fn):
        try:
            return fn()
        except HTTPException:
            raise
        except Exception as e:  # upstream YouTube / ytmusicapi errors
            raise HTTPException(502, f"YouTube Music request failed: {_redact(e)}") from e

    # ------------------------------- meta -------------------------------- #
    def musicapi_is_configured() -> bool:
        """Configured per the (injectable) client factory, else env."""
        try:
            client = app.state.musicapi_client_factory()
        except Exception:
            return musicapi_configured()
        if client is None:
            return False
        configured = getattr(client, "configured", None)
        return bool(configured) if configured is not None \
            else musicapi_configured()

    def free_music_status() -> dict:
        try:
            client = app.state.free_music_client_factory()
            return client.status() if client is not None else {}
        except Exception:
            return {}

    def tidal_linked() -> bool:
        try:
            client = app.state.tidal_client_factory()
            return bool(client and client.status().get("linked"))
        except Exception:
            return False

    @app.get("/api/health")
    def health():
        free_music = free_music_status()
        return {"ok": True, "service": "tunely-backend",
                "authConfigured": auth_configured(),  # deprecated Google linking
                "veromeConfigured": verome_base_url() is not None,
                "veromeUrl": verome_base_url(),
                "discordConfigured": discord_configured(),
                "musicbrainzConfigured": True,  # no key required
                "spotify23Configured": spotify23_configured(),
                "musicapiConfigured": musicapi_is_configured(),
                "tidalConfigured": tidal_available(),
                "tidalLinked": tidal_linked(),
                "freeMusic": free_music,
                "openverseConfigured": bool(
                    (free_music.get("openverse") or {}).get("configured")),
                "archiveConfigured": bool(
                    (free_music.get("archive") or {}).get("configured")),
                "ccmixterConfigured": bool(
                    (free_music.get("ccmixter") or {}).get("configured")),
                "freesoundConfigured": bool(
                    (free_music.get("freesound") or {}).get("configured")),
                "musopenConfigured": bool(
                    (free_music.get("musopen") or {}).get("configured")),
                "napsterConfigured": bool(
                    (free_music.get("napster") or {}).get("configured")),
                "sevendigitalConfigured": bool(
                    (free_music.get("7digital") or {}).get("configured")),
                "publicSearch": "Verome-API primary, ytmusicapi fallback"}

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
        found = try_verome(lambda v: v.search(q, filter=filter, limit=limit))
        if found is not None:
            return {"query": q, "filter": filter, "results": found,
                    "source": "verome"}
        results = guard(lambda: public_client().search(q, filter=filter, limit=limit))
        return {"query": q, "filter": filter, "source": "ytmusicapi",
                "results": [normalize_search_result(r) for r in results]}

    @app.get("/api/songs/{video_id}")
    def song(video_id: str):
        found = try_verome(lambda v: v.song(video_id))
        if found is not None:
            return {**found, "source": "verome"}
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
        """Lyrics chain: Verome -> LRCLIB -> LrcApi (api.lrc.cx) ->
        YouTube Music timed lyrics -> honest {available: false}.

        Pass title/artist (the app already has them) so the chain can
        run without a lookup; otherwise they're derived from the Verome
        song, then the ytmusicapi watch playlist. Always 200.
        """
        watch_title, watch_artist = title, artist
        yt_browse_id = None
        if not (watch_title and watch_artist):
            found_song = try_verome(lambda v: v.song(video_id))
            if found_song:
                watch_title = watch_title or found_song.get("title")
                watch_artist = watch_artist or found_song.get("artist")
        if not (watch_title and watch_artist):
            try:
                watch = public_client().get_watch_playlist(
                    videoId=video_id, limit=1) or {}
                tracks = watch.get("tracks") or []
                track = next((t for t in tracks
                              if t.get("videoId") == video_id),
                             tracks[0] if tracks else {})
                watch_title = watch_title or track.get("title")
                if not watch_artist:
                    names = [a.get("name") for a in track.get("artists") or []
                             if isinstance(a, dict) and a.get("name")]
                    watch_artist = ", ".join(names) or None
                yt_browse_id = watch.get("lyrics")
            except Exception:
                pass
        def done(found):
            return {**found, "videoId": video_id,
                    "title": watch_title, "artist": watch_artist}

        if watch_title and watch_artist:
            found = try_verome(
                lambda v: v.lyrics(watch_title, watch_artist, durationSeconds))
            if found:
                return done(found)
        if watch_title:
            for fetcher in (app.state.lrclib_fetcher, app.state.lrcapi_fetcher):
                try:
                    found = fetcher(watch_title, watch_artist, album,
                                    durationSeconds)
                except Exception:
                    found = None
                if found:
                    return done(found)
        # Last resort: YouTube Music timed lyrics.
        try:
            if yt_browse_id is None:
                watch = public_client().get_watch_playlist(
                    videoId=video_id, limit=1) or {}
                yt_browse_id = watch.get("lyrics")
                if not watch_title:
                    tracks = watch.get("tracks") or []
                    if tracks:
                        watch_title = tracks[0].get("title")
            if yt_browse_id:
                found = normalize_yt_lyrics(
                    public_client().get_lyrics(yt_browse_id, timestamps=True))
                if found:
                    return done(found)
        except Exception:
            pass
        return {"available": False, "synced": False, "lyrics": None, "lines": [],
                "source": None, "videoId": video_id,
                "title": watch_title, "artist": watch_artist,
                "reason": "No lyrics found via Verome, LRCLIB, LrcApi or "
                          "YouTube Music for this track."}

    @app.get("/api/albums/{browse_id}")
    def album(browse_id: str):
        found = try_verome(lambda v: v.album(browse_id))
        if found is not None:
            return {**found, "source": "verome"}
        return normalize_album(guard(lambda: public_client().get_album(browse_id)))

    @app.get("/api/artists/{channel_id}")
    def artist(channel_id: str):
        found = try_verome(lambda v: v.artist(channel_id))
        if found is not None:
            return {**found, "source": "verome"}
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
        found = try_verome(lambda v: v.playlist(playlist_id, limit=limit))
        if found is not None:
            return {**found, "source": "verome"}
        raw = guard(lambda: public_client().get_playlist(playlist_id, limit=limit))
        return normalize_playlist(raw, with_tracks=True)

    @app.get("/api/charts")
    def charts(country: str = "ZZ"):
        found = try_verome(lambda v: v.charts(country))
        if found is not None:
            return found
        return guard(lambda: public_client().get_charts(country))

    def charts_playlist_id(client, country: str) -> Optional[str]:
        videos = (client.get_charts(country) or {}).get("videos") or []
        return next((v.get("playlistId") for v in videos
                     if isinstance(v, dict) and v.get("playlistId")), None)

    @app.get("/api/trending")
    def trending(country: str = "IN", limit: int = Query(default=20, ge=1, le=100)):
        """Real trending tracks (Verome, else charts playlist via ytmusicapi)."""
        found = try_verome(lambda v: v.trending(country, limit=limit))
        if found is not None:
            return found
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
        """The charts/trending playlist itself (metadata + tracks).
        Verome has no trending playlist, so one is synthesized from its
        trending tracks; ytmusicapi fallback resolves the real playlist."""
        found = try_verome(lambda v: v.trending(country, limit=limit))
        if found is not None:
            playlist = {"type": "playlist", "id": None,
                        "title": f"Trending {country}", "description": None,
                        "author": "Verome", "privacy": None,
                        "trackCount": len(found["tracks"]),
                        "thumbnails": [], "thumbnailUrl": None,
                        "likeStatus": None, "tracks": found["tracks"]}
            return {"country": country, "playlist": playlist,
                    "tracks": found["tracks"], "source": "verome"}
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

    @app.get("/api/radio")
    def radio(videoId: str = Query(min_length=1, max_length=64),
              limit: int = Query(default=25, ge=1, le=100)):
        """Radio mix seeded by a song (Verome, else watch playlist)."""
        found = try_verome(lambda v: v.radio(videoId, limit=limit))
        if found is not None:
            return found
        def load():
            watch = public_client().get_watch_playlist(
                videoId=videoId, radio=True, limit=limit) or {}
            return {"seedVideoId": videoId, "source": "ytmusicapi",
                    "tracks": [normalize_song(t)
                               for t in watch.get("tracks") or []][:limit]}
        return guard(load)

    @app.get("/api/related/{video_id}")
    def related(video_id: str, limit: int = Query(default=20, ge=1, le=100)):
        found = try_verome(lambda v: v.related(video_id, limit=limit))
        if found is not None:
            return found
        def load():
            watch = public_client().get_watch_playlist(
                videoId=video_id, limit=limit + 1) or {}
            tracks = [normalize_song(t) for t in watch.get("tracks") or []
                      if t.get("videoId") != video_id]
            return {"seedVideoId": video_id, "source": "ytmusicapi",
                    "tracks": tracks[:limit]}
        return guard(load)

    @app.get("/api/top/artists")
    def top_artists(country: Optional[str] = None,
                    limit: int = Query(default=20, ge=1, le=100)):
        found = try_verome(lambda v: v.top_artists(country, limit=limit))
        if found is not None:
            return found
        def load():
            q = f"{country} artists" if country else "top artists"
            results = public_client().search(q, filter="artists", limit=limit)
            return {"country": country, "source": "ytmusicapi",
                    "artists": [normalize_artist(r) for r in results]}
        return guard(load)

    @app.get("/api/top/tracks")
    def top_tracks(country: Optional[str] = None,
                   limit: int = Query(default=20, ge=1, le=100)):
        found = try_verome(lambda v: v.top_tracks(country, limit=limit))
        if found is not None:
            return found
        return trending(country=country or "IN", limit=limit)

    @app.get("/api/featured-albums")
    def featured_albums(limit: int = Query(default=20, ge=1, le=50),
                        languages: Optional[str] = Query(default=None, max_length=1000),
                        artists: Optional[str] = Query(default=None, max_length=1000)):
        """Official artist albums for Home/Search/Library, newest first.

        ytmusicapi has no get_new_releases in this version, so aggregate
        album search (filter='albums') across catalogues, dropping
        compilations / random uploads (see is_official_artist_album) and
        deduping by id/title. Personalize with ?languages=telugu,tamil
        and/or ?artists=Arijit Singh,Anirudh — when either is given, only
        those catalogues/artists are searched instead of the defaults.
        Partial search failures degrade to fewer albums.
        """
        langs, names = parse_csv_param(languages), parse_csv_param(artists)
        if not langs and not names:
            langs = ["bollywood", "punjabi", "tamil", "telugu", "english"]
            names = ["Arijit Singh"]
        sources = personalized_sources(langs, names)

        def load():
            albums = None
            verome = verome_client()
            if verome is not None:
                try:
                    _, found = collect_official_albums(
                        VeromeSearchAdapter(verome), sources,
                        per_query_limit=max(10, limit))
                    albums = found or None  # empty -> ytmusicapi fallback
                except Exception:
                    albums = None
            if albums is None:
                _, albums = collect_official_albums(
                    public_client(), sources, per_query_limit=max(10, limit))
            def year_key(a):
                try:
                    return int(a.get("year") or 0)
                except (TypeError, ValueError):
                    return 0
            albums.sort(key=year_key, reverse=True)
            return {"albums": albums[:limit],
                    "languages": [s["language"] for s in sources if s["language"]],
                    "artists": [s["artist"] for s in sources if s["artist"]],
                    "queries": [s["query"] for s in sources]}
        return guard(load)

    @app.get("/api/movie-hits")
    def movie_hits(limit: int = Query(default=12, ge=1, le=50),
                   language: Optional[str] = Query(
                       default=None, pattern="^(bollywood|telugu|tamil)$"),
                   languages: Optional[str] = Query(default=None, max_length=1000),
                   artists: Optional[str] = Query(default=None, max_length=1000)):
        """Official movie albums for the current month, per language
        (Bollywood / Telugu / Tamil by default).

        Album search only (filter='albums'), filtered to official artist
        albums and deduped by id/title; "playlists" stays in the shape
        but is empty. Personalize with ?languages=telugu,malayalam and/or
        ?artists=Anirudh (the legacy single ?language= still works and is
        merged in); when any are given, only those are searched. Partial
        failures degrade to fewer sections; only a total upstream failure
        is a 502.
        """
        now = datetime.now(timezone.utc)
        month, year = now.strftime("%B"), now.year
        langs = parse_csv_param(languages)
        if language and language not in [lang.lower() for lang in langs]:
            langs.insert(0, language)
        names = parse_csv_param(artists)
        if not langs and not names:
            langs = ["bollywood", "telugu", "tamil"]
        sources = personalized_sources(langs, names, movie=True,
                                       month=month, year=year)

        def load():
            sections = albums = None
            verome = verome_client()
            if verome is not None:
                try:
                    found_sections, found = collect_official_albums(
                        VeromeSearchAdapter(verome), sources,
                        per_query_limit=limit)
                    if found:
                        sections, albums = found_sections, found
                except Exception:
                    sections = albums = None
            if albums is None:
                sections, albums = collect_official_albums(
                    public_client(), sources, per_query_limit=limit)
            return {"month": month, "year": year, "sections": sections,
                    "albums": albums[:limit * len(sources)],
                    "playlists": [],
                    "languages": [s["language"] for s in sources if s["language"]],
                    "artists": [s["artist"] for s in sources if s["artist"]],
                    "queries": [s["query"] for s in sources]}
        return guard(load)

    # ----------------------------- musicbrainz --------------------------- #
    # Metadata search/lookups/enrich (app/musicbrainz.py). No key needed;
    # upstream calls are rate-limited (>=1.1s apart) and cached 6h.
    def musicbrainz_client():
        client = app.state.musicbrainz_client_factory()
        if client is None:
            raise HTTPException(503, "MusicBrainz is not configured.")
        return client

    def mb_guard(fn):
        try:
            return fn()
        except HTTPException:
            raise
        except MusicBrainzError as e:
            # Upstream 503 (their rate limit) stays 503 so clients can
            # back off; anything else upstream is a 502.
            status = 503 if e.status == 503 else 502
            headers = ({"Retry-After": str(int(e.retry_after))}
                       if e.retry_after else None)
            raise HTTPException(status, f"MusicBrainz request failed: {e}",
                                headers=headers) from e
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
        except Exception as e:
            raise HTTPException(502, f"MusicBrainz request failed: {e}") from e

    @app.get("/api/musicbrainz/search")
    def musicbrainz_search(
            q: str = Query(min_length=1, max_length=300),
            type: str = Query(default="artist",
                              pattern="^(artist|release|recording|release-group)$"),
            limit: int = Query(default=10, ge=1, le=25)):
        results = mb_guard(lambda: musicbrainz_client().search(
            q, entity_type=type, limit=limit))
        if isinstance(results, dict):  # tolerate dict-shaped fakes/clients
            results = results.get("results") or []
        return {"query": q, "type": type, "source": "musicbrainz",
                "results": results}

    @app.get("/api/musicbrainz/artist")
    def musicbrainz_artist_by_name(
            name: str = Query(min_length=1, max_length=300)):
        found = mb_guard(lambda: musicbrainz_client().artist_by_name(name))
        if not found:
            raise HTTPException(404, f"No MusicBrainz artist matching {name!r}")
        return found

    @app.get("/api/musicbrainz/artist/{mbid}")
    def musicbrainz_artist(mbid: str = PathParam(pattern=r"^[\w-]{1,64}$")):
        found = mb_guard(lambda: musicbrainz_client().get_artist(mbid))
        if not found:
            raise HTTPException(404, f"No MusicBrainz artist {mbid}")
        return found

    @app.get("/api/musicbrainz/release/{mbid}")
    def musicbrainz_release(mbid: str = PathParam(pattern=r"^[\w-]{1,64}$")):
        found = mb_guard(lambda: musicbrainz_client().get_release(mbid))
        if not found:
            raise HTTPException(404, f"No MusicBrainz release {mbid}")
        return found

    @app.get("/api/musicbrainz/recording/{mbid}")
    def musicbrainz_recording(mbid: str = PathParam(pattern=r"^[\w-]{1,64}$")):
        found = mb_guard(lambda: musicbrainz_client().get_recording(mbid))
        if not found:
            raise HTTPException(404, f"No MusicBrainz recording {mbid}")
        return found

    @app.get("/api/musicbrainz/enrich")
    def musicbrainz_enrich(
            artist: Optional[str] = Query(default=None, max_length=300),
            album: Optional[str] = Query(default=None, max_length=300),
            track: Optional[str] = Query(default=None, max_length=300)):
        """Best-match MusicBrainz metadata for an artist/album/track.

        Best-effort: upstream failure is 200 with null sections and an
        ``error`` field, never a 500 (enrichment must not break playback
        screens). At least one of artist/album/track is required.
        """
        artist = (artist or "").strip() or None
        album = (album or "").strip() or None
        track = (track or "").strip() or None
        if not (artist or album or track):
            raise HTTPException(
                422, "Provide at least one of artist, album, track")
        try:
            found = musicbrainz_client().enrich(
                artist=artist, album=album, track=track) or {}
        except Exception as e:
            found = {"error": str(e)[:500]}
        return {"source": "musicbrainz",
                "artist": found.get("artist"),
                "release": found.get("release"),
                "recording": found.get("recording"),
                "error": found.get("error")}

    # ----------------------------- spotify23 ----------------------------- #
    # Optional Spotify23 RapidAPI metadata/search/lyrics (app/spotify23.py).
    # Needs RAPIDAPI_KEY; without it status is clear and data routes 503.
    # Download/stream endpoints are hard-blocked in the client, never used.
    def spotify23_client():
        client = app.state.spotify23_client_factory()
        if client is None:
            raise HTTPException(503, "Spotify23 is not configured. "
                "Set RAPIDAPI_KEY in backend/.env (see backend/README.md).")
        return client

    def s23_guard(fn):
        try:
            return fn()
        except HTTPException:
            raise
        except Spotify23NotConfigured as e:
            raise HTTPException(503, f"Spotify23 is not configured: {e} "
                "Set RAPIDAPI_KEY in backend/.env.") from e
        except Spotify23Error as e:
            status = e.status if e.status in (400, 401, 403, 404, 429) else 502
            raise HTTPException(status,
                                f"Spotify23 request failed: {e}") from e
        except ValueError as e:
            raise HTTPException(422, str(e)) from e
        except Exception as e:
            raise HTTPException(502, f"Spotify23 request failed: {e}") from e

    @app.get("/api/spotify23/status")
    def spotify23_status_route():
        try:
            return spotify23_client().status()
        except HTTPException:
            return {"source": "spotify23", "configured": False,
                    "available": False,
                    "reason": "Set RAPIDAPI_KEY in backend/.env."}

    @app.get("/api/spotify23/search")
    def spotify23_search(
            q: str = Query(min_length=1, max_length=300),
            type: str = Query(default="tracks",
                              pattern="^(tracks|albums|artists|playlists)$"),
            limit: int = Query(default=20, ge=1, le=50),
            offset: int = Query(default=0, ge=0, le=1000)):
        return s23_guard(lambda: spotify23_client().search(
            q, type=type, limit=limit, offset=offset))

    @app.get("/api/spotify23/track/{track_id}")
    def spotify23_track(track_id: str = PathParam(pattern=r"^[\w:.-]{1,200}$")):
        found = s23_guard(lambda: spotify23_client().track(track_id))
        if not found:
            raise HTTPException(404, f"No Spotify track {track_id}")
        return found

    @app.get("/api/spotify23/album/{album_id}")
    def spotify23_album(album_id: str = PathParam(pattern=r"^[\w:.-]{1,200}$")):
        found = s23_guard(lambda: spotify23_client().album(album_id))
        if not found:
            raise HTTPException(404, f"No Spotify album {album_id}")
        return found

    @app.get("/api/spotify23/artist/{artist_id}")
    def spotify23_artist(artist_id: str = PathParam(pattern=r"^[\w:.-]{1,200}$")):
        found = s23_guard(lambda: spotify23_client().artist(artist_id))
        if not found:
            raise HTTPException(404, f"No Spotify artist {artist_id}")
        return found

    @app.get("/api/spotify23/lyrics/{track_id}")
    def spotify23_lyrics(track_id: str = PathParam(pattern=r"^[\w:.-]{1,200}$")):
        return s23_guard(lambda: spotify23_client().lyrics(track_id))

    # ------------------------------ generate ----------------------------- #
    # Optional MusicAPI.ai AI song generation (app/musicapi.py). Needs
    # MUSICAPI_KEY; without it status is clear, data routes 503, and
    # nothing is called upstream. The key never reaches a response.
    def musicapi_client():
        client = app.state.musicapi_client_factory()
        if client is None:
            raise HTTPException(503, "MusicAPI.ai is not configured. "
                "Set MUSICAPI_KEY in backend/.env (see backend/README.md).")
        return client

    def musicapi_guard(fn):
        try:
            return fn()
        except HTTPException:
            raise
        except MusicAPINotConfigured as e:
            raise HTTPException(503, f"MusicAPI.ai is not configured: "
                f"{_redact(e)} Set MUSICAPI_KEY in backend/.env.") from e
        except MusicAPIError as e:
            # Auth / credits / rate-limit pass through so clients can
            # react; anything else upstream is a 502.
            status = e.status if e.status in (401, 402, 429) else 502
            raise HTTPException(status, "MusicAPI.ai request failed: "
                                f"{_redact(e)}") from e
        except ValueError as e:
            raise HTTPException(422, _redact(e)) from e
        except Exception as e:
            raise HTTPException(502, "MusicAPI.ai request failed: "
                                f"{_redact(e)}") from e

    @app.get("/api/generate/status")
    def generate_status():
        try:
            client = musicapi_client()
        except HTTPException:
            return {"source": "musicapi", "configured": False,
                    "available": False,
                    "reason": "Set MUSICAPI_KEY in backend/.env."}
        status = client.status()
        return {"source": "musicapi",
                "configured": bool(status.get("configured")),
                "available": bool(status.get("available")),
                "reason": status.get("reason")}

    @app.post("/api/generate")
    def generate_create(body: GenerateBody):
        """Start a generation -> {taskId, status}.

        Description mode by default (prompt describes the song);
        custom mode (prompt is the lyrics) when customMode is true or
        both title and tags are given. Poll GET /api/generate/{taskId}.
        """
        return musicapi_guard(lambda: musicapi_client().create(
            body.prompt, tags=body.tags, title=body.title,
            custom_mode=body.customMode, mv=body.mv))

    @app.get("/api/generate/{task_id}")
    def generate_task(task_id: str = PathParam(
            pattern=r"^[A-Za-z0-9._:-]{1,200}$")):
        """Poll a generation -> {taskId, status, songs, error} with
        status pending | running | succeeded | failed."""
        return musicapi_guard(lambda: musicapi_client().task(task_id))


    # ------------------------------- tidal ------------------------------- #
    # TIDAL via tidalapi (app/tidal.py): device-OAuth account linking,
    # METADATA ONLY (search/playlists/favorites + tidal.com deep links).
    # No stream URLs / downloads ever; tokens stay server-side.
    def tidal_client():
        client = app.state.tidal_client_factory()
        if client is None:
            raise HTTPException(503, "TIDAL is not available on the server.")
        return client

    def tidal_guard(fn):
        try:
            return fn()
        except HTTPException:
            raise
        except TidalNotConfigured as e:
            raise HTTPException(503, _redact(e)) from e
        except TidalNotLinked as e:
            raise HTTPException(401, _redact(e)) from e
        except TidalError as e:
            status = e.status if e.status in (401, 422, 429, 503) else 502
            raise HTTPException(status, _redact(e)) from e
        except Exception as e:
            raise HTTPException(502, f"TIDAL request failed: {_redact(e)}") from e

    @app.get("/api/tidal/status")
    def tidal_status_route():
        try:
            return tidal_client().status()
        except HTTPException:
            return {"source": "tidal", "configured": False, "linked": False,
                    "available": False, "user": None,
                    "reason": "TIDAL is not available on the server."}
        except Exception:
            return {"source": "tidal", "configured": tidal_available(),
                    "linked": False, "available": tidal_available(),
                    "user": None, "reason": "TIDAL status unavailable."}

    @app.post("/api/tidal/login/start")
    def tidal_login_start():
        """Start device OAuth -> {verificationUrl, userCode, expiresIn}."""
        return tidal_guard(lambda: tidal_client().login_start())

    @app.get("/api/tidal/login/check")
    @app.post("/api/tidal/login/check")
    def tidal_login_check():
        """Poll device OAuth once -> {linked, pending, user?}."""
        return tidal_guard(lambda: tidal_client().login_check())

    @app.post("/api/tidal/logout")
    def tidal_logout():
        return tidal_guard(lambda: tidal_client().logout())

    @app.get("/api/tidal/search")
    def tidal_search(q: str = Query(min_length=1, max_length=200),
                     type: str = Query(default="all", pattern=(
                         "^(all|tracks|albums|artists|playlists|"
                         "track|album|artist|playlist|song|songs)$")),
                     limit: int = Query(default=20, ge=1, le=50)):
        return tidal_guard(lambda: tidal_client().search(q, type, limit))

    @app.get("/api/tidal/playlists")
    def tidal_playlists(limit: int = Query(default=50, ge=1, le=100)):
        return tidal_guard(lambda: tidal_client().playlists(limit))

    @app.get("/api/tidal/favorites")
    def tidal_favorites(type: str = Query(default="tracks", pattern=(
                            "^(tracks|albums|artists|playlists|"
                            "track|album|artist|playlist|song|songs)$")),
                        limit: int = Query(default=50, ge=1, le=100)):
        return tidal_guard(lambda: tidal_client().favorites(type, limit))

    # ---------------------------- free music ----------------------------- #
    # CC/public-domain full audio (Openverse, Internet Archive, ccMixter,
    # Freesound, Musopen) + optional licensed Napster/7digital previews.
    # One failing/disabled source never 500s: it reports in `error(s)`.
    def free_music_client():
        client = app.state.free_music_client_factory()
        if client is None:
            raise HTTPException(503, "Free Music is not available.")
        return client

    @app.get("/api/free-music/status")
    def free_music_status_route():
        return {"sources": free_music_status()}

    @app.get("/api/free-music/search")
    def free_music_search(
            q: str = Query(default="", max_length=200),
            source: str = Query(default="all", pattern=(
                "^(all|openverse|archive|ccmixter|freesound|musopen|"
                "napster|7digital)$")),
            limit: int = Query(default=20, ge=1, le=50)):
        client = free_music_client()
        try:
            if source == "all":
                return client.search_all(q, limit)
            return client.search(source, q, limit)
        except FreeMusicError as e:
            raise HTTPException(422, _redact(e)) from e
        except Exception as e:
            raise HTTPException(
                502, f"Free Music request failed: {_redact(e)}") from e

    @app.get("/api/free-music/{source}/search")
    def free_music_source_search(
            source: str = PathParam(pattern=(
                "^(openverse|archive|ccmixter|freesound|musopen|"
                "napster|7digital)$")),
            q: str = Query(default="", max_length=200),
            limit: int = Query(default=20, ge=1, le=50)):
        return free_music_client().search(source, q, limit)

    @app.get("/api/free-music/{source}/status")
    def free_music_source_status(
            source: str = PathParam(pattern=(
                "^(openverse|archive|ccmixter|freesound|musopen|"
                "napster|7digital)$"))):
        return {"source": source,
                **(free_music_status().get(source) or
                   {"configured": False, "available": False})}

    # -------------------- auth (deprecated: Google) ---------------------- #
    @app.get("/api/auth/status", deprecated=True)
    def auth_status(response: Response,
                    tunely_session: Optional[str] = Cookie(default=None)):
        sid = session_id(response, tunely_session)
        rec = store.get(sid)
        return {"authConfigured": auth_configured(),
                "linked": bool(rec.get("token")),
                "pending": bool(rec.get("pending"))}

    @app.post("/api/auth/start", deprecated=True)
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

    @app.post("/api/auth/poll", deprecated=True)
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

    @app.post("/api/auth/logout", deprecated=True)
    def auth_logout(tunely_session: Optional[str] = Cookie(default=None)):
        if tunely_session:
            store.clear_token(tunely_session)
        return {"linked": False}


    # ------------------------------ discord ------------------------------ #
    # OAuth2 identify linking + presence payload builder (app/discord.py).
    # The signed `state` carries the session id (HMAC) because the OAuth
    # redirect lands in a browser that may not hold the app's session
    # cookie; the app can poll /api/discord/status?state=... afterwards.
    def _discord_state_key() -> bytes:
        secret = (os.getenv("TUNELY_SESSION_SECRET", "").strip()
                  or os.getenv("DISCORD_CLIENT_SECRET", "").strip()
                  or "tunely-dev")
        return secret.encode()

    def _make_discord_state(sid: str, nonce: str) -> str:
        payload = f"{sid}.{nonce}"
        sig = hmac.new(_discord_state_key(), payload.encode(),
                       hashlib.sha256).hexdigest()[:32]
        return f"{payload}.{sig}"

    def _parse_discord_state(state: Optional[str]) -> Optional[tuple[str, str]]:
        parts = (state or "").split(".")
        if len(parts) != 3:
            return None
        sid, nonce, sig = parts
        expected = hmac.new(_discord_state_key(), f"{sid}.{nonce}".encode(),
                            hashlib.sha256).hexdigest()[:32]
        return (sid, nonce) if hmac.compare_digest(sig, expected) else None

    def _require_discord():
        client = app.state.discord_client_factory()
        if not client.configured:
            raise HTTPException(503, "Discord linking is not configured on "
                "the server. Set DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET "
                "and DISCORD_REDIRECT_URI in backend/.env (see "
                "backend/README.md).")
        return client

    @app.get("/api/discord/status")
    def discord_status(response: Response,
                       state: Optional[str] = Query(default=None),
                       tunely_session: Optional[str] = Cookie(default=None)):
        sid = tunely_session
        parsed = _parse_discord_state(state)
        if parsed:
            sid = parsed[0]
        sid = session_id(response, sid)
        rec = store.get(sid)
        discord = rec.get("discord") or {}
        return {"configured": discord_configured(),
                "linked": bool(discord.get("user")),
                "user": public_user(discord.get("user")),
                "presence": rec.get("discord_presence"),
                "nowPlaying": rec.get("now_playing")}

    @app.get("/api/discord/start")
    def discord_start(response: Response,
                      tunely_session: Optional[str] = Cookie(default=None)):
        client = _require_discord()
        sid = session_id(response, tunely_session)
        nonce = secrets.token_urlsafe(16)
        store.update(sid, discord_state_nonce=nonce,
                     discord_state_expires_at=time.time() + 600)
        state = _make_discord_state(sid, nonce)
        auth_url = client.auth_url(state)
        return {"authUrl": auth_url, "url": auth_url, "state": state,
                "expiresIn": 600,
                "next": "Open authUrl, approve, then poll "
                        "GET /api/discord/status?state=<state>."}

    def _discord_callback(code: Optional[str], state: Optional[str],
                          response: Response):
        client = _require_discord()
        if not code:
            raise HTTPException(400, "Missing Discord authorization code.")
        parsed = _parse_discord_state(state)
        if not parsed:
            raise HTTPException(400, "Invalid or missing Discord state. "
                                     "Start again via GET /api/discord/start.")
        sid, nonce = parsed
        rec = store.get(sid)
        if rec.get("discord_state_nonce") != nonce or \
                time.time() > rec.get("discord_state_expires_at", 0):
            raise HTTPException(400, "Discord linking state expired or "
                                     "already used. Start again via "
                                     "GET /api/discord/start.")
        try:
            token = client.exchange_code(code)
            user = client.fetch_user(token["access_token"])
        except DiscordError as e:
            raise HTTPException(e.status, str(e)) from e
        store.update(sid, discord={"user": user, "token": token},
                     discord_state_nonce=None, discord_state_expires_at=None)
        response.set_cookie(SESSION_COOKIE, sid, httponly=True, path="/",
                            samesite="lax",
                            secure=bool(os.getenv("VERCEL")),
                            max_age=60 * 60 * 24 * 30)
        return {"linked": True, "user": public_user(user)}

    @app.get("/api/discord/callback")
    def discord_callback_get(response: Response,
                             code: Optional[str] = Query(default=None),
                             state: Optional[str] = Query(default=None)):
        return _discord_callback(code, state, response)

    @app.post("/api/discord/callback")
    def discord_callback_post(response: Response,
                              body: dict = Body(default={})):
        return _discord_callback(body.get("code"), body.get("state"), response)

    @app.post("/api/discord/logout")
    def discord_logout(tunely_session: Optional[str] = Cookie(default=None)):
        if tunely_session:
            store.update(tunely_session, discord=None,
                         discord_presence=None, now_playing=None)
        return {"linked": False}

    @app.post("/api/discord/presence")
    def discord_presence(response: Response, body: dict = Body(default={}),
                         tunely_session: Optional[str] = Cookie(default=None)):
        """Store now-playing for this session; return the Discord
        activity payload ("Listening to Tunely") for the client to apply
        via RPC/gateway. {isPlaying: false} (or no title) clears it.
        Works without Discord env/linked account: it is a pure builder
        + per-session store; `linked` reports account state."""
        sid = session_id(response, tunely_session)
        presence = build_presence(body or {})
        rec = store.get(sid)
        store.update(sid, discord_presence=presence,
                     now_playing=body if presence else None)
        return {"ok": True,
                "linked": bool((rec.get("discord") or {}).get("user")),
                "configured": discord_configured(),
                "presence": presence, "activity": presence}

    @app.get("/api/discord/presence")
    def discord_presence_get(tunely_session: Optional[str] = Cookie(default=None)):
        rec = store.get(tunely_session) if tunely_session else {}
        return {"presence": rec.get("discord_presence"),
                "nowPlaying": rec.get("now_playing")}

    # ------------------------------ library (deprecated) ----------------- #
    @app.get("/api/library/playlists", deprecated=True)
    def library_playlists(limit: int = Query(default=50, ge=1, le=200),
                          tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_playlists(limit=limit))
        return {"playlists": [normalize_playlist(p) for p in raw]}

    @app.get("/api/library/liked", deprecated=True)
    def library_liked(limit: int = Query(default=100, ge=1, le=500),
                      tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_liked_songs(limit=limit))
        tracks = raw.get("tracks", []) if isinstance(raw, dict) else raw
        return {"tracks": [normalize_song(t) for t in tracks]}

    @app.get("/api/library/songs", deprecated=True)
    def library_songs(limit: int = Query(default=50, ge=1, le=500),
                      tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_songs(limit=limit))
        return {"tracks": [normalize_song(t) for t in raw]}

    @app.get("/api/library/albums", deprecated=True)
    def library_albums(limit: int = Query(default=50, ge=1, le=200),
                       tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_albums(limit=limit))
        return {"albums": [normalize_album(a) for a in raw]}

    @app.get("/api/library/artists", deprecated=True)
    def library_artists(limit: int = Query(default=50, ge=1, le=200),
                        tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_library_artists(limit=limit))
        return {"artists": [normalize_artist(a) for a in raw]}

    @app.get("/api/library/history", deprecated=True)
    def library_history(tunely_session: Optional[str] = Cookie(default=None)):
        client = authed_client(tunely_session)
        raw = guard(lambda: client.get_history())
        return {"tracks": [normalize_song(t) for t in raw]}

    @app.post("/api/library/playlists", status_code=201, deprecated=True)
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

    @app.post("/api/library/playlists/{playlist_id}/items", deprecated=True)
    def add_items(playlist_id: str, body: PlaylistItemsBody,
                  tunely_session: Optional[str] = Cookie(default=None)):
        if not body.videoIds:
            raise HTTPException(422, "videoIds is required")
        client = authed_client(tunely_session)
        result = guard(lambda: client.add_playlist_items(playlist_id, body.videoIds))
        return {"ok": True, "playlistId": playlist_id, "added": body.videoIds, "raw": result}

    @app.delete("/api/library/playlists/{playlist_id}/items", deprecated=True)
    def remove_items(playlist_id: str, body: PlaylistItemsBody,
                     tunely_session: Optional[str] = Cookie(default=None)):
        videos = body.items or [{"videoId": v} for v in body.videoIds]
        if not videos:
            raise HTTPException(422, "Provide items [{videoId, setVideoId}] (setVideoId from playlist tracks)")
        client = authed_client(tunely_session)
        result = guard(lambda: client.remove_playlist_items(playlist_id, videos))
        return {"ok": True, "playlistId": playlist_id, "removed": videos, "raw": result}

    @app.post("/api/library/songs/{video_id}/like", deprecated=True)
    def like_song(video_id: str, body: LikeBody = LikeBody(),
                  tunely_session: Optional[str] = Cookie(default=None)):
        if body.rating not in ("LIKE", "DISLIKE", "INDIFFERENT"):
            raise HTTPException(422, "rating must be LIKE, DISLIKE or INDIFFERENT")
        client = authed_client(tunely_session)
        from ytmusicapi.models.content.enums import LikeStatus
        result = guard(lambda: client.rate_song(video_id, LikeStatus[body.rating]))
        return {"ok": True, "videoId": video_id, "rating": body.rating, "raw": result}

    @app.post("/api/library/playlists/{playlist_id}/like", deprecated=True)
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
