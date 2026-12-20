"""TIDAL integration via EbbLabs/python-tidal (``tidalapi``) -- METADATA ONLY.

The user links their own TIDAL account with the device OAuth flow
(``Session.login_oauth()``): the backend returns a verification link +
user code, the user approves in their browser, and the resulting OAuth
tokens are stored **server-side only** (``tidal-session.json``, mode
0600, in the backend data dir -- ``/tmp`` on Vercel, ``backend/data/``
locally, both gitignored/ephemeral). Tokens are never returned to the
client and never logged. No password is ever handled.

Hard rules, enforced by construction -- this module only ever calls:

    session.login_oauth() / process_link_login()  (device OAuth)
    session.load_oauth_session() / check_login()  (restore + verify)
    session.search(...)                            (metadata search)
    session.user.playlists()                       (user playlists)
    session.user.favorites.tracks/albums/artists/playlists()

It NEVER calls ``get_stream`` / ``get_url`` / any download or playback
extraction, and normalized results contain no audio/stream URL fields.
Tracks/albums/artists/playlists carry a ``tidalUrl`` deep link
(``https://tidal.com/track/{id}`` etc.) so the app can open TIDAL
itself ("Open in TIDAL") instead of playing extracted audio.

``tidalapi`` is imported lazily: if it is not installed the client
reports ``configured: False`` and data methods raise
:class:`TidalNotConfigured` instead of crashing the backend.
``session_factory`` / ``data_dir`` / ``clock`` are injectable for tests
(no real login in tests).
"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

SOURCE = "tidal"
SEARCH_TYPES = ("all", "tracks", "albums", "artists", "playlists")
_TYPE_ALIASES = {"track": "tracks", "song": "tracks", "songs": "tracks",
                 "album": "albums", "artist": "artists",
                 "playlist": "playlists"}
# Fields that must never appear in a normalized result.
_FORBIDDEN_KEYS = frozenset({
    "audioUrl", "audio_url", "streamUrl", "stream_url", "stream",
    "downloadUrl", "download_url", "url", "manifest", "urls",
})

__all__ = [
    "SEARCH_TYPES", "SOURCE", "TidalClient", "TidalError",
    "TidalNotConfigured", "TidalNotLinked", "default_tidal_client",
    "normalize_album", "normalize_artist", "normalize_playlist",
    "normalize_track", "tidal_available",
]


class TidalError(RuntimeError):
    """TIDAL request failed / unusable response."""

    def __init__(self, message: str, *, status: Optional[int] = None):
        super().__init__(message)
        self.status = status


class TidalNotConfigured(TidalError):
    """tidalapi package not installed on the server."""


class TidalNotLinked(TidalError):
    """No linked TIDAL account (or the stored session expired)."""


def tidal_available() -> bool:
    try:
        import tidalapi  # noqa: F401
        return True
    except Exception:
        return False


def _default_data_dir() -> Path:
    """Same resolution as main.default_data_dir (kept local to avoid a
    circular import): TUNELY_DATA_DIR, else /tmp on Vercel, else
    backend/data/ (gitignored)."""
    configured = os.getenv("TUNELY_DATA_DIR", "").strip()
    if configured:
        path = Path(configured).expanduser()
        if path.is_absolute():
            return path
        return Path(__file__).resolve().parent.parent / path
    if os.getenv("VERCEL"):
        return Path(tempfile.gettempdir()) / "tunely-data"
    return Path(__file__).resolve().parent.parent / "data"


def _new_session():
    try:
        import tidalapi
    except Exception as e:
        raise TidalNotConfigured(
            "tidalapi is not installed on the server.") from e
    return tidalapi.Session()


# --------------------------------------------------------------------------- #
# Defensive normalization (tidalapi objects or plain dicts; metadata only)
# --------------------------------------------------------------------------- #
def _get(obj: Any, *names: str) -> Any:
    for name in names:
        if isinstance(obj, dict):
            value = obj.get(name)
        else:
            value = getattr(obj, name, None)
        if value is not None and value != "":
            return value
    return None


def _text(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _int(value: Any) -> Optional[int]:
    try:
        return int(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def _artist_name(obj: Any) -> Optional[str]:
    artist = _get(obj, "artist")
    name = _text(_get(artist, "name")) if artist is not None else None
    if name:
        return name
    artists = _get(obj, "artists") or []
    names = [_text(_get(a, "name")) for a in artists
             if _text(_get(a, "name"))]
    return ", ".join(names) or None


def _cover(obj: Any) -> Optional[str]:
    """Square cover URL from image(640)/cover fields; never a stream URL."""
    for candidate in (obj, _get(obj, "album")):
        if candidate is None:
            continue
        image = _get(candidate, "image")
        if callable(image):
            for dims in (640, 480, 320):
                try:
                    url = image(dims)
                except Exception:
                    continue
                if isinstance(url, str) and url.startswith("http"):
                    return url
        elif isinstance(image, str) and image.startswith("http"):
            return image
        for field in ("coverUrl", "thumbnailUrl", "thumbnail", "cover_url"):
            value = _get(candidate, field)
            if isinstance(value, str) and value.startswith("http"):
                return value
    return None


def _clean(out: dict) -> dict:
    return {k: v for k, v in out.items() if k not in _FORBIDDEN_KEYS}


def normalize_track(raw: Any) -> dict:
    track_id = _text(_get(raw, "id"))
    album = _get(raw, "album")
    duration = _int(_get(raw, "duration"))
    return _clean({
        "id": track_id,
        "type": "track",
        "title": _text(_get(raw, "name", "title", "full_name")),
        "artist": _artist_name(raw),
        "album": _text(_get(album, "name", "title")) if album else None,
        "albumId": _text(_get(album, "id")) if album else None,
        "duration": duration,
        "durationMs": duration * 1000 if duration is not None else None,
        "cover": _cover(raw),
        "thumbnailUrl": _cover(raw),
        "explicit": bool(_get(raw, "explicit")) or None,
        "tidalUrl": f"https://tidal.com/track/{track_id}" if track_id else None,
        "source": SOURCE,
    })


def normalize_album(raw: Any) -> dict:
    album_id = _text(_get(raw, "id"))
    duration = _int(_get(raw, "duration"))
    return _clean({
        "id": album_id,
        "type": "album",
        "title": _text(_get(raw, "name", "title")),
        "artist": _artist_name(raw),
        "duration": duration,
        "durationMs": duration * 1000 if duration is not None else None,
        "trackCount": _int(_get(raw, "num_tracks", "trackCount")),
        "year": _int(_get(raw, "year")),
        "cover": _cover(raw),
        "thumbnailUrl": _cover(raw),
        "tidalUrl": f"https://tidal.com/album/{album_id}" if album_id else None,
        "source": SOURCE,
    })


def normalize_artist(raw: Any) -> dict:
    artist_id = _text(_get(raw, "id"))
    return _clean({
        "id": artist_id,
        "type": "artist",
        "title": _text(_get(raw, "name", "title")),
        "artist": _text(_get(raw, "name", "title")),
        "cover": _cover(raw),
        "thumbnailUrl": _cover(raw),
        "tidalUrl": f"https://tidal.com/artist/{artist_id}" if artist_id else None,
        "source": SOURCE,
    })


def normalize_playlist(raw: Any) -> dict:
    playlist_id = _text(_get(raw, "id", "uuid"))
    duration = _int(_get(raw, "duration"))
    return _clean({
        "id": playlist_id,
        "type": "playlist",
        "title": _text(_get(raw, "name", "title")),
        "artist": _text(_get(_get(raw, "creator"), "name"))
        if _get(raw, "creator") else None,
        "description": _text(_get(raw, "description")),
        "duration": duration,
        "durationMs": duration * 1000 if duration is not None else None,
        "trackCount": _int(_get(raw, "num_tracks", "trackCount")),
        "cover": _cover(raw),
        "thumbnailUrl": _cover(raw),
        "tidalUrl": (f"https://tidal.com/playlist/{playlist_id}"
                     if playlist_id else None),
        "source": SOURCE,
    })


_NORMALIZERS = {"tracks": normalize_track, "albums": normalize_album,
                "artists": normalize_artist, "playlists": normalize_playlist}


class TidalClient:
    """One linked TIDAL account, metadata only. Thread-safe-ish (lock
    around session/pending state); reuse a singleton in production."""

    def __init__(self, *, data_dir: Optional[Path] = None,
                 session_factory: Optional[Callable[[], Any]] = None,
                 clock: Callable[[], float] = time.time):
        self._data_dir = Path(data_dir) if data_dir else _default_data_dir()
        self._session_factory = session_factory or _new_session
        self._clock = clock
        self._lock = threading.Lock()
        self._session: Any = None        # logged-in tidalapi Session
        self._pending: Optional[dict] = None  # {session, login, future, expires_at}

    # -- storage (server-side only, 0600, never returned/logged) ------- #
    @property
    def _session_file(self) -> Path:
        return self._data_dir / "tidal-session.json"

    @property
    def _pending_file(self) -> Path:
        return self._data_dir / "tidal-pending.json"

    def _write_json(self, path: Path, data: dict) -> None:
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data))
            os.chmod(tmp, 0o600)
            tmp.replace(path)
        except Exception:
            pass  # read-only FS: in-memory state still works this instance

    def _read_json(self, path: Path) -> Optional[dict]:
        try:
            data = json.loads(path.read_text())
            return data if isinstance(data, dict) else None
        except Exception:
            return None

    def _save_tokens(self, session: Any) -> None:
        expiry = getattr(session, "expiry_time", None)
        self._write_json(self._session_file, {
            "token_type": getattr(session, "token_type", None) or "Bearer",
            "access_token": getattr(session, "access_token", None),
            "refresh_token": getattr(session, "refresh_token", None),
            "expiry_time": expiry.isoformat() if hasattr(expiry, "isoformat")
            else (str(expiry) if expiry else None),
        })

    def _clear_files(self) -> None:
        for path in (self._session_file, self._pending_file):
            try:
                path.unlink(missing_ok=True)
            except Exception:
                pass

    # -- session lifecycle ---------------------------------------------- #
    def _restore_session(self) -> Optional[Any]:
        """Logged-in session from memory or stored tokens, else None.
        Never raises for a stale/expired stored session."""
        if self._session is not None:
            try:
                if self._session.check_login():
                    return self._session
            except Exception:
                pass
            self._session = None
        stored = self._read_json(self._session_file)
        if not stored or not stored.get("access_token"):
            return None
        try:
            session = self._session_factory()
            ok = session.load_oauth_session(
                stored.get("token_type") or "Bearer",
                stored["access_token"],
                stored.get("refresh_token"),
                stored.get("expiry_time"))
            if not ok or not session.check_login():
                return None
        except TidalNotConfigured:
            raise
        except Exception:
            return None
        self._session = session
        self._save_tokens(session)  # persist any refreshed token
        return session

    def _require_session(self) -> Any:
        session = self._restore_session()
        if session is None:
            raise TidalNotLinked(
                "TIDAL account not linked. Connect TIDAL in Profile first.")
        return session

    def _user_summary(self, session: Any) -> Optional[dict]:
        user = getattr(session, "user", None)
        if user is None:
            return None
        name = _text(_get(user, "username")) or " ".join(
            p for p in (_text(_get(user, "first_name")),
                        _text(_get(user, "last_name"))) if p) or None
        return {"id": _text(_get(user, "id")), "username": name}

    # -- public API ------------------------------------------------------ #
    def status(self) -> dict:
        if not tidal_available() and self._session_factory is _new_session:
            return {"source": SOURCE, "configured": False, "linked": False,
                    "available": False, "user": None,
                    "reason": "tidalapi is not installed on the server."}
        try:
            session = self._restore_session()
        except TidalNotConfigured:
            return {"source": SOURCE, "configured": False, "linked": False,
                    "available": False, "user": None,
                    "reason": "tidalapi is not installed on the server."}
        pending = self._pending is not None or (
            (self._read_json(self._pending_file) or {}).get("expires_at", 0)
            > self._clock())
        return {"source": SOURCE, "configured": True,
                "available": True, "linked": session is not None,
                "pending": bool(pending and session is None),
                "user": self._user_summary(session) if session else None,
                "reason": None if session else
                "Connect TIDAL in Profile to link your account."}

    def login_start(self) -> dict:
        """Begin device OAuth via login_oauth(); returns only the
        verification link/code + expiry (device_code stays server-side)."""
        with self._lock:
            session = self._session_factory()  # raises if not installed
            try:
                login, future = session.login_oauth()
            except TidalError:
                raise
            except Exception as e:
                raise TidalError(f"TIDAL login could not start: {e}") from e
            expires_in = _int(_get(login, "expires_in")) or 300
            expires_at = self._clock() + expires_in
            self._pending = {"session": session, "login": login,
                             "future": future, "expires_at": expires_at}
            # Persist device_code (server-side only) so login/check can
            # finish after a cold start where the polling thread is gone.
            self._write_json(self._pending_file, {
                "device_code": _text(_get(login, "device_code")),
                "user_code": _text(_get(login, "user_code")),
                "verification_uri": _text(_get(login, "verification_uri")),
                "verification_uri_complete":
                    _text(_get(login, "verification_uri_complete")),
                "interval": _get(login, "interval") or 5,
                "expires_at": expires_at,
            })
            return {
                "source": SOURCE, "linked": False, "pending": True,
                "verificationUrl": _text(
                    _get(login, "verification_uri_complete",
                         "verification_uri")),
                "verificationUri": _text(_get(login, "verification_uri")),
                "userCode": _text(_get(login, "user_code")),
                "expiresIn": expires_in,
                "interval": _int(_get(login, "interval")) or 5,
                "next": "Open verificationUrl, approve with your TIDAL "
                        "account, then poll /api/tidal/login/check.",
            }

    def login_check(self) -> dict:
        """Poll once: {linked: true} when approved, else pending/expired."""
        with self._lock:
            session = self._restore_session()
            if session is not None:
                return {"source": SOURCE, "linked": True, "pending": False,
                        "user": self._user_summary(session)}
            pending = self._pending
            if pending is not None:
                future = pending.get("future")
                if future is not None and future.done():
                    try:
                        ok = bool(future.result())
                    except Exception:
                        ok = False
                    self._pending = None
                    if ok and pending["session"].check_login():
                        return self._finish_login(pending["session"])
                    self._clear_pending_file()
                    return {"source": SOURCE, "linked": False,
                            "pending": False, "expired": True,
                            "reason": "TIDAL login expired. Connect again."}
                if self._clock() > pending["expires_at"]:
                    self._pending = None
                    self._clear_pending_file()
                    return {"source": SOURCE, "linked": False,
                            "pending": False, "expired": True,
                            "reason": "TIDAL login expired. Connect again."}
                return {"source": SOURCE, "linked": False, "pending": True}
            # Cold start: no polling thread, finish from stored device_code.
            stored = self._read_json(self._pending_file)
            if not stored or not stored.get("device_code"):
                return {"source": SOURCE, "linked": False, "pending": False,
                        "reason": "No TIDAL login in progress. "
                                  "POST /api/tidal/login/start first."}
            if self._clock() > float(stored.get("expires_at") or 0):
                self._clear_pending_file()
                return {"source": SOURCE, "linked": False, "pending": False,
                        "expired": True,
                        "reason": "TIDAL login expired. Connect again."}
            try:
                from tidalapi.session import LinkLogin
                login = LinkLogin({
                    "expiresIn": max(1, int(float(stored["expires_at"])
                                            - self._clock())),
                    "userCode": stored.get("user_code") or "",
                    "verificationUri": stored.get("verification_uri") or "",
                    "verificationUriComplete":
                        stored.get("verification_uri_complete") or "",
                    "interval": stored.get("interval") or 5,
                    "deviceCode": stored["device_code"],
                })
                session = self._session_factory()
                ok = session.process_link_login(login, until_expiry=False)
            except TidalNotConfigured:
                raise
            except Exception:
                # Not approved yet (authorization_pending) or transient.
                return {"source": SOURCE, "linked": False, "pending": True}
            if ok and session.check_login():
                return self._finish_login(session)
            return {"source": SOURCE, "linked": False, "pending": True}

    def _finish_login(self, session: Any) -> dict:
        self._session = session
        self._pending = None
        self._save_tokens(session)
        self._clear_pending_file()
        return {"source": SOURCE, "linked": True, "pending": False,
                "user": self._user_summary(session)}

    def _clear_pending_file(self) -> None:
        try:
            self._pending_file.unlink(missing_ok=True)
        except Exception:
            pass

    def logout(self) -> dict:
        with self._lock:
            self._session = None
            self._pending = None
            self._clear_files()
        return {"source": SOURCE, "linked": False, "pending": False}

    # -- metadata -------------------------------------------------------- #
    def search(self, query: str, type: str = "all", limit: int = 20) -> dict:
        query = (query or "").strip()
        if not query:
            raise TidalError("q is required", status=422)
        kind = _TYPE_ALIASES.get((type or "all").lower(),
                                 (type or "all").lower())
        if kind not in SEARCH_TYPES:
            raise TidalError(f"type must be one of {SEARCH_TYPES}", status=422)
        session = self._require_session()
        models = None
        if kind != "all":
            try:
                import tidalapi
                models = [{"tracks": tidalapi.Track, "albums": tidalapi.Album,
                           "artists": tidalapi.Artist,
                           "playlists": tidalapi.Playlist}[kind]]
            except Exception:
                models = None
        try:
            results = session.search(query, models=models, limit=limit)
        except Exception as e:
            raise TidalError(f"TIDAL search failed: {e}") from e
        out: dict[str, Any] = {"source": SOURCE, "query": query, "type": kind}
        for key in ("tracks", "albums", "artists", "playlists"):
            items = _get(results, key) or []
            out[key] = [_NORMALIZERS[key](item) for item in list(items)[:limit]]
        out["results"] = (out[kind] if kind != "all" else
                          out["tracks"] + out["albums"] +
                          out["artists"] + out["playlists"])
        return out

    def playlists(self, limit: int = 50) -> dict:
        session = self._require_session()
        user = getattr(session, "user", None)
        items: list = []
        try:
            if user is not None and callable(getattr(user, "playlists", None)):
                items = list(user.playlists() or [])
            if not items and user is not None:
                favorites = getattr(user, "favorites", None)
                if favorites is not None and callable(
                        getattr(favorites, "playlists", None)):
                    items = list(favorites.playlists(limit=limit) or [])
        except Exception as e:
            raise TidalError(f"TIDAL playlists failed: {e}") from e
        playlists = [normalize_playlist(p) for p in items[:limit]]
        return {"source": SOURCE, "playlists": playlists,
                "results": playlists}

    def favorites(self, type: str = "tracks", limit: int = 50) -> dict:
        kind = _TYPE_ALIASES.get((type or "tracks").lower(),
                                 (type or "tracks").lower())
        if kind not in _NORMALIZERS:
            raise TidalError(
                f"type must be one of {tuple(_NORMALIZERS)}", status=422)
        session = self._require_session()
        favorites = getattr(getattr(session, "user", None), "favorites", None)
        getter = getattr(favorites, kind, None) if favorites else None
        if not callable(getter):
            raise TidalError("TIDAL favorites unavailable for this account.")
        try:
            items = list(getter(limit=limit) or [])
        except Exception as e:
            raise TidalError(f"TIDAL favorites failed: {e}") from e
        results = [_NORMALIZERS[kind](item) for item in items[:limit]]
        return {"source": SOURCE, "type": kind, kind: results,
                "results": results}


_default_client: Optional[TidalClient] = None
_default_lock = threading.Lock()


def default_tidal_client() -> TidalClient:
    """Shared singleton so pending-login state + session survive
    across requests on one instance."""
    global _default_client
    with _default_lock:
        if _default_client is None:
            _default_client = TidalClient()
        return _default_client
