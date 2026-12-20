"""Spotify23 RapidAPI client (metadata / search / lyrics only).

Talks to ``https://spotify23.p.rapidapi.com`` with the key taken from
the environment -- ``RAPIDAPI_KEY`` first, ``SPOTIFY23_RAPIDAPI_KEY``
as an alias -- and never hard-coded. Without a key nothing is called:
:meth:`Spotify23Client.status` reports ``configured: False`` and every
data method raises :class:`Spotify23NotConfigured`.

Only these upstream paths are ever requested (allow-listed in
``_get``)::

    GET /search/?q=&type=tracks|albums|artists|playlists&offset=0&limit=
    GET /tracks/?ids=
    GET /albums/?ids=
    GET /artists/?ids=
    GET /track_lyrics/?id=

Download / stream / mp3 style endpoints are hard-blocked: any path
containing ``download``, ``stream`` or ``mp3`` (and any path outside
the allow-list) raises :class:`Spotify23BlockedPath` before any
network call. This client returns metadata and lyrics text only; it
never fetches audio.

Parsing is defensive: Spotify23 search wraps items as
``{"tracks": {"items": [{"data": {...}}]}}`` with ``albumOfTrack`` /
``coverArt.sources`` / ``artists.items[].profile.name`` field names,
while ``/tracks/`` etc. return classic Spotify objects
(``duration_ms``, ``album.images``, ``external_urls``). Both shapes
(and minor variants) normalize into the backend's usual dict shapes
(``title``, ``artists``, ``artist``, ``durationMs``,
``thumbnailUrl``, ...).

``fetch`` / ``clock`` / ``cache_ttl`` are injectable for tests.
``fetch(url, headers) -> (status, parsed_json)`` (a 3-tuple with
response headers is also accepted); the default implementation is
urllib-only with a timeout. Successful responses are cached in
memory per client instance, so production code should reuse one
client (see :func:`default_spotify23_client`).
"""
from __future__ import annotations

import copy
import json
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Optional

RAPIDAPI_HOST = "spotify23.p.rapidapi.com"
BASE_URL = f"https://{RAPIDAPI_HOST}"
SOURCE = "spotify23"
DEFAULT_TIMEOUT_SECONDS = 10.0
DEFAULT_CACHE_TTL_SECONDS = 10 * 60  # 10 min: search/lyrics move slowly
_MAX_CACHE_ENTRIES = 512

SEARCH_TYPES = ("tracks", "albums", "artists", "playlists")
_SEARCH_ALIASES = {"track": "tracks", "album": "albums",
                   "artist": "artists", "playlist": "playlists",
                   "song": "tracks", "songs": "tracks"}

# The only upstream paths this client may call. Anything else --
# download/stream/mp3 endpoints above all -- is refused in _get.
_ALLOWED_PATHS = frozenset({
    "/search/", "/tracks/", "/albums/", "/artists/", "/track_lyrics/",
})
_BLOCKED_SUBSTRINGS = ("download", "stream", "mp3")

__all__ = [
    "BASE_URL", "RAPIDAPI_HOST", "SEARCH_TYPES", "SOURCE",
    "Spotify23BlockedPath", "Spotify23Client", "Spotify23Error",
    "Spotify23NotConfigured", "default_spotify23_client",
    "normalize_album", "normalize_artist", "normalize_lyrics",
    "normalize_playlist", "normalize_track", "spotify23_configured",
    "spotify23_status",
]


class Spotify23Error(RuntimeError):
    """Spotify23 unreachable / error payload / unusable response."""

    def __init__(self, message: str, *, status: Optional[int] = None):
        super().__init__(message)
        self.status = status


class Spotify23NotConfigured(Spotify23Error):
    """No RAPIDAPI_KEY / SPOTIFY23_RAPIDAPI_KEY in the environment."""


class Spotify23BlockedPath(Spotify23Error, ValueError):
    """Refused path: download/stream/mp3 or outside the allow-list."""


def _env_api_key() -> Optional[str]:
    for var in ("RAPIDAPI_KEY", "SPOTIFY23_RAPIDAPI_KEY"):
        value = (os.getenv(var) or "").strip()
        if value:
            return value
    return None


def spotify23_configured() -> bool:
    """True when a RapidAPI key is present in the environment."""
    return _env_api_key() is not None


def spotify23_status() -> dict:
    """Status dict for a fresh env-configured client (no network)."""
    return Spotify23Client().status()


# --------------------------------------------------------------------------- #
# Defensive field extraction (Spotify23-wrapped + classic Spotify shapes)
# --------------------------------------------------------------------------- #
def _unwrap(raw: Any) -> dict:
    """{"data": {...}} search item -> inner dict; anything else as-is."""
    if isinstance(raw, dict) and isinstance(raw.get("data"), dict):
        merged = dict(raw["data"])
        for key, value in raw.items():
            if key != "data":
                merged.setdefault(key, value)
        return merged
    return raw if isinstance(raw, dict) else {}


def _id_from_uri(uri: Any) -> Optional[str]:
    if isinstance(uri, str) and ":" in uri:
        tail = uri.rstrip("/").rsplit(":", 1)[-1].strip()
        return tail or None
    return None


def _entity_id(item: dict) -> Optional[str]:
    return item.get("id") or _id_from_uri(item.get("uri"))


def _clean_id(value: Any, kind: str) -> str:
    """Accept a bare id, ``spotify:<kind>:<id>`` URI, or open.spotify URL."""
    text = str(value or "").strip()
    if not text:
        raise ValueError(f"{kind} id is required")
    if text.startswith("spotify:"):
        text = text.rsplit(":", 1)[-1]
    elif "open.spotify.com" in text:
        path = urllib.parse.urlparse(text).path.strip("/").split("/")
        if path:
            text = path[-1]
    text = text.split("?")[0].split("#")[0].strip()
    if not text:
        raise ValueError(f"{kind} id is required")
    return text


def _int_or_none(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str) and value.strip():
        try:
            return int(float(value.strip()))
        except ValueError:
            return None
    return None


def _images_from(raw: Any) -> list[dict]:
    """images[] / coverArt.sources[] / images.items[].sources[] -> thumbs."""
    out: list[dict] = []
    if isinstance(raw, str):
        return [{"url": raw, "width": None, "height": None}] if raw else []
    if isinstance(raw, dict):
        for key in ("sources", "items", "images", "thumbnails"):
            if raw.get(key):
                return _images_from(raw[key])
        raw = [raw] if raw.get("url") else []
    for entry in raw or []:
        if isinstance(entry, dict) and entry.get("sources"):
            out.extend(_images_from(entry["sources"]))
        elif isinstance(entry, dict) and entry.get("url"):
            out.append({"url": entry["url"],
                        "width": _int_or_none(entry.get("width")),
                        "height": _int_or_none(entry.get("height"))})
    seen, unique = set(), []
    for thumb in out:
        if thumb["url"] not in seen:
            seen.add(thumb["url"])
            unique.append(thumb)
    return unique


def _thumbnails(item: dict, *extra_sources: Any) -> list[dict]:
    for source in (item.get("images"), item.get("coverArt"),
                   item.get("thumbnails"), item.get("image"),
                   (item.get("visuals") or {}).get("avatarImage")
                   if isinstance(item.get("visuals"), dict) else None,
                   *extra_sources):
        thumbs = _images_from(source)
        if thumbs:
            return thumbs
    return []


def _thumbnail_url(thumbs: list[dict]) -> Optional[str]:
    if not thumbs:
        return None
    # Widest known image wins (Spotify lists largest-first, coverArt
    # sources smallest-first); fall back to the first entry.
    return max(thumbs, key=lambda t: t.get("width") or 0)["url"]


def _artists(item: dict) -> list[dict]:
    raw = item.get("artists")
    if isinstance(raw, dict):  # {"items": [{profile: {name}, uri}, ...]}
        raw = raw.get("items") or []
    if isinstance(raw, str):
        raw = [{"name": raw}]
    out = []
    for entry in raw or []:
        if isinstance(entry, str):
            entry = {"name": entry}
        if not isinstance(entry, dict):
            continue
        profile = entry.get("profile") if isinstance(
            entry.get("profile"), dict) else {}
        name = entry.get("name") or profile.get("name")
        if name:
            out.append({"id": _entity_id(entry), "name": name})
    if not out:
        single = item.get("artist")
        if isinstance(single, dict) and single.get("name"):
            out = [{"id": _entity_id(single), "name": single["name"]}]
        elif isinstance(single, str) and single:
            out = [{"id": None, "name": single}]
    return out


def _artist_string(artists: list[dict]) -> Optional[str]:
    return ", ".join(a["name"] for a in artists) or None


def _spotify_url(item: dict) -> Optional[str]:
    external = item.get("external_urls")
    if isinstance(external, dict) and external.get("spotify"):
        return external["spotify"]
    return item.get("spotifyUrl") or item.get("url") or None


def _duration_ms(item: dict) -> Optional[int]:
    for key in ("duration_ms", "durationMs", "durationInMs"):
        value = _int_or_none(item.get(key))
        if value is not None:
            return value
    duration = item.get("duration")
    if isinstance(duration, dict):
        value = _int_or_none(duration.get("totalMilliseconds")
                             or duration.get("total_ms"))
        if value is not None:
            return value
    seconds = _int_or_none(item.get("duration_seconds")
                           or item.get("durationSeconds"))
    return seconds * 1000 if seconds is not None else None


def _is_explicit(item: dict) -> bool:
    if isinstance(item.get("explicit"), bool):
        return item["explicit"]
    if isinstance(item.get("isExplicit"), bool):
        return item["isExplicit"]
    rating = item.get("contentRating")
    if isinstance(rating, dict):
        return str(rating.get("label") or "").upper() == "EXPLICIT"
    return False


def _release(item: dict) -> tuple[Optional[str], Optional[str]]:
    """(releaseDate, year) from release_date or date{year,month,day}."""
    date = item.get("release_date") or item.get("releaseDate")
    if isinstance(date, str) and date:
        return date, date[:4] if date[:4].isdigit() else None
    raw = item.get("date")
    if isinstance(raw, dict):
        iso = raw.get("isoString") or raw.get("iso_string")
        year = _int_or_none(raw.get("year"))
        if isinstance(iso, str) and iso:
            return iso[:10], str(year) if year else iso[:4]
        if year:
            month, day = _int_or_none(raw.get("month")), _int_or_none(
                raw.get("day"))
            if month and day:
                return f"{year:04d}-{month:02d}-{day:02d}", str(year)
            return str(year), str(year)
    year = item.get("year")
    return None, str(year) if year else None


def _total_tracks(item: dict) -> Optional[int]:
    value = _int_or_none(item.get("total_tracks") or item.get("totalTracks")
                         or item.get("trackCount"))
    if value is not None:
        return value
    tracks = item.get("tracks")
    if isinstance(tracks, dict):
        return _int_or_none(tracks.get("total"))
    if isinstance(tracks, list):
        return len(tracks)
    return None


def _track_list(raw: Any, *, album: Optional[dict] = None) -> list[dict]:
    """tracks{items:[track|{track: track}]} / tracks[...] -> [track]."""
    items = raw.get("items") if isinstance(raw, dict) else raw
    out = []
    for entry in items or []:
        entry = _unwrap(entry)
        if isinstance(entry.get("track"), dict):  # playlist item wrapper
            entry = entry["track"]
        track = normalize_track(entry, album=album)
        if track:
            out.append(track)
    return out


# --------------------------------------------------------------------------- #
# Normalizers
# --------------------------------------------------------------------------- #
def normalize_track(raw: Any, *, album: Optional[dict] = None) -> Optional[dict]:
    item = _unwrap(raw)
    title = item.get("name") or item.get("title")
    if not item or not title:
        return None
    raw_album = item.get("album") or item.get("albumOfTrack")
    album_thumbs: list[dict] = []
    if album is None and isinstance(raw_album, dict) and (
            raw_album.get("name") or raw_album.get("title")
            or _entity_id(raw_album)):
        album = {"id": _entity_id(raw_album),
                 "title": raw_album.get("name") or raw_album.get("title")}
        album_thumbs = _thumbnails(raw_album)
    artists = _artists(item)
    thumbs = _thumbnails(item, album_thumbs)
    duration_ms = _duration_ms(item)
    return {
        "type": "track",
        "id": _entity_id(item),
        "title": title,
        "name": title,
        "artists": artists,
        "artist": _artist_string(artists),
        "album": album,
        "durationMs": duration_ms,
        "durationSeconds": (duration_ms // 1000
                            if duration_ms is not None else None),
        "thumbnails": thumbs,
        "thumbnailUrl": _thumbnail_url(thumbs),
        "isExplicit": _is_explicit(item),
        "popularity": _int_or_none(item.get("popularity")),
        "trackNumber": _int_or_none(item.get("track_number")
                                    or item.get("trackNumber")),
        "uri": item.get("uri"),
        "spotifyUrl": _spotify_url(item),
        "source": SOURCE,
    }


def normalize_album(raw: Any) -> Optional[dict]:
    item = _unwrap(raw)
    title = item.get("name") or item.get("title")
    if not item or not title:
        return None
    artists = _artists(item)
    thumbs = _thumbnails(item)
    release_date, year = _release(item)
    album_ref = {"id": _entity_id(item), "title": title}
    tracks = _track_list(item.get("tracks"), album=album_ref) \
        if item.get("tracks") else []
    return {
        "type": "album",
        "id": _entity_id(item),
        "title": title,
        "name": title,
        "artists": artists,
        "artist": _artist_string(artists),
        "albumType": item.get("album_type") or item.get("albumType")
                     or item.get("type"),
        "releaseDate": release_date,
        "year": year,
        "totalTracks": _total_tracks(item),
        "trackCount": _total_tracks(item),
        "genres": list(item.get("genres") or []),
        "label": item.get("label"),
        "popularity": _int_or_none(item.get("popularity")),
        "thumbnails": thumbs,
        "thumbnailUrl": _thumbnail_url(thumbs),
        "tracks": tracks,
        "uri": item.get("uri"),
        "spotifyUrl": _spotify_url(item),
        "source": SOURCE,
    }


def normalize_artist(raw: Any) -> Optional[dict]:
    item = _unwrap(raw)
    profile = item.get("profile") if isinstance(item.get("profile"), dict) \
        else {}
    name = item.get("name") or item.get("title") or profile.get("name")
    if not item or not name:
        return None
    thumbs = _thumbnails(item)
    followers = item.get("followers")
    if isinstance(followers, dict):
        followers = followers.get("total")
    return {
        "type": "artist",
        "id": _entity_id(item),
        "name": name,
        "title": name,
        "genres": list(item.get("genres") or []),
        "popularity": _int_or_none(item.get("popularity")),
        "followers": _int_or_none(followers),
        "thumbnails": thumbs,
        "thumbnailUrl": _thumbnail_url(thumbs),
        "uri": item.get("uri"),
        "spotifyUrl": _spotify_url(item),
        "source": SOURCE,
    }


def normalize_playlist(raw: Any) -> Optional[dict]:
    item = _unwrap(raw)
    title = item.get("name") or item.get("title")
    if not item or not title:
        return None
    thumbs = _thumbnails(item)
    owner = item.get("owner") or item.get("author")
    if isinstance(owner, dict):
        owner = owner.get("display_name") or owner.get("name")
    tracks = _track_list(item.get("tracks")) if item.get("tracks") else []
    return {
        "type": "playlist",
        "id": _entity_id(item),
        "title": title,
        "name": title,
        "description": item.get("description") or None,
        "owner": owner if isinstance(owner, str) else None,
        "author": owner if isinstance(owner, str) else None,
        "totalTracks": _total_tracks(item),
        "trackCount": _total_tracks(item),
        "thumbnails": thumbs,
        "thumbnailUrl": _thumbnail_url(thumbs),
        "tracks": tracks,
        "uri": item.get("uri"),
        "spotifyUrl": _spotify_url(item),
        "source": SOURCE,
    }


_NORMALIZERS = {"tracks": normalize_track, "albums": normalize_album,
                "artists": normalize_artist, "playlists": normalize_playlist}


def _line_start_ms(line: dict) -> Optional[int]:
    for key in ("startMs", "startTimeMs", "timeMs", "start_time_ms",
                "startTimeMilliseconds"):
        value = _int_or_none(line.get(key))
        if value is not None:
            return value
    for key in ("startTime", "start_time", "time"):
        raw = line.get(key)
        if isinstance(raw, (int, float)) and not isinstance(raw, bool):
            # Bare startTime is seconds in some shapes, ms in others;
            # a song position under ~2.7h in seconds is the sane read.
            return int(raw * 1000) if raw < 10000 else int(raw)
        value = _int_or_none(raw)
        if value is not None:
            return value * 1000 if value < 10000 else value
    return None


def normalize_lyrics(raw: Any, track_id: Optional[str] = None) -> dict:
    """Spotify23 /track_lyrics/ payload -> lyrics dict (never raises).

    Handles ``{"lyrics": {"syncType": ..., "lines": [{"startTimeMs":
    "1234", "words": "..."}]}}`` plus ``lines[].text/startMs`` and
    plain-string variants. Always returns
    ``{available, synced, lines: [{startMs, text}], lyrics, source,
    trackId}`` with ``available: False`` when there is nothing usable.
    """
    unavailable = {"available": False, "synced": False, "lines": [],
                   "lyrics": "", "source": SOURCE, "trackId": track_id}
    if not isinstance(raw, dict):
        return unavailable
    container = raw.get("lyrics") if isinstance(raw.get("lyrics"), dict) \
        else raw
    plain = raw.get("lyrics") if isinstance(raw.get("lyrics"), str) else None
    if plain is None and isinstance(container.get("lyrics"), str):
        plain = container["lyrics"]
    sync_type = str(container.get("syncType") or raw.get("syncType")
                    or "").upper()

    lines: list[dict] = []
    raw_lines = container.get("lines") or raw.get("lines") or []
    for entry in raw_lines if isinstance(raw_lines, list) else []:
        if isinstance(entry, str):
            entry = {"words": entry}
        if not isinstance(entry, dict):
            continue
        text = entry.get("words")
        if text is None:
            text = entry.get("text") or entry.get("line") or ""
        text = str(text).strip()
        if not text:
            continue
        lines.append({"startMs": _line_start_ms(entry), "text": text})
    if lines:
        lines.sort(key=lambda line: (line["startMs"] is None,
                                     line["startMs"] or 0))
        synced = "UNSYNCED" not in sync_type and any(
            line["startMs"] is not None for line in lines)
        return {"available": True, "synced": synced, "lines": lines,
                "lyrics": (plain.strip() if plain and plain.strip()
                           else "\n".join(line["text"] for line in lines)),
                "source": SOURCE, "trackId": track_id}
    if plain and plain.strip():
        text_lines = [line.strip() for line in plain.splitlines()
                      if line.strip()]
        return {"available": True, "synced": False,
                "lines": [{"startMs": None, "text": line}
                          for line in text_lines],
                "lyrics": plain.strip(), "source": SOURCE,
                "trackId": track_id}
    return unavailable


# --------------------------------------------------------------------------- #
# Client
# --------------------------------------------------------------------------- #
class Spotify23Client:
    """Sync client; ``fetch``/``clock`` injectable for tests.

    ``api_key=None`` (default) reads ``RAPIDAPI_KEY`` /
    ``SPOTIFY23_RAPIDAPI_KEY`` from the environment on every call, so
    a long-lived client picks the key up when it is set. Pass an
    explicit string to pin a key, or ``""`` to force unconfigured.
    """

    def __init__(self, api_key: Optional[str] = None, *,
                 host: str = RAPIDAPI_HOST,
                 base_url: Optional[str] = None,
                 timeout: float = DEFAULT_TIMEOUT_SECONDS,
                 fetch: Optional[Callable[..., tuple]] = None,
                 clock: Optional[Callable[[], float]] = None,
                 cache_ttl: float = DEFAULT_CACHE_TTL_SECONDS):
        self._api_key = api_key.strip() if isinstance(api_key, str) else None
        self.host = host
        self.base_url = (base_url or f"https://{host}").rstrip("/")
        self.timeout = timeout
        self._fetch = fetch or self._urllib_fetch
        self._clock = clock or time.monotonic
        self.cache_ttl = cache_ttl
        self._cache: dict[str, tuple[float, Any]] = {}
        self._cache_lock = threading.Lock()

    # ------------------------------ config ------------------------------- #
    def _key(self) -> Optional[str]:
        if self._api_key is not None:
            return self._api_key or None
        return _env_api_key()

    @property
    def configured(self) -> bool:
        return self._key() is not None

    def status(self) -> dict:
        """Clear configured/not-configured status; never calls upstream."""
        configured = self.configured
        return {
            "source": SOURCE,
            "host": self.host,
            "configured": configured,
            "available": configured,
            "reason": None if configured else (
                "Spotify23 is not configured: set RAPIDAPI_KEY "
                "(or SPOTIFY23_RAPIDAPI_KEY) in the backend environment."),
        }

    # ------------------------------ transport ---------------------------- #
    def _urllib_fetch(self, url: str, headers: dict) -> tuple:
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request,
                                        timeout=self.timeout) as resp:
                body = resp.read().decode("utf-8", "replace")
                return resp.status, json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            try:
                data = json.loads(e.read().decode("utf-8", "replace"))
            except Exception:
                data = None
            return e.code, data

    def _cache_get(self, url: str) -> Any:
        with self._cache_lock:
            entry = self._cache.get(url)
            if entry is None:
                return None
            expires_at, data = entry
            if self._clock() >= expires_at:
                del self._cache[url]
                return None
            return copy.deepcopy(data)

    def _cache_put(self, url: str, data: Any) -> None:
        if self.cache_ttl <= 0:
            return
        with self._cache_lock:
            self._cache.pop(url, None)
            self._cache[url] = (self._clock() + self.cache_ttl,
                                copy.deepcopy(data))
            while len(self._cache) > _MAX_CACHE_ENTRIES:
                self._cache.pop(next(iter(self._cache)))

    @staticmethod
    def _guard_path(path: str) -> str:
        clean = "/" + str(path or "").strip().strip("/") + "/"
        lowered = clean.lower()
        if any(blocked in lowered for blocked in _BLOCKED_SUBSTRINGS):
            raise Spotify23BlockedPath(
                f"Spotify23 path {path!r} is blocked: metadata, search "
                "and lyrics only -- no download/stream endpoints.")
        if clean not in _ALLOWED_PATHS:
            raise Spotify23BlockedPath(
                f"Spotify23 path {path!r} is not in the metadata/"
                f"search/lyrics allow-list {sorted(_ALLOWED_PATHS)}.")
        return clean

    def _get(self, path: str, params: Optional[dict] = None, *,
             allow_404: bool = False) -> Any:
        """GET an allow-listed path -> parsed JSON (None on allowed 404)."""
        clean_path = self._guard_path(path)  # guard before key/network
        key = self._key()
        if not key:
            raise Spotify23NotConfigured(self.status()["reason"])
        clean_params = {k: v for k, v in (params or {}).items()
                        if v is not None}
        url = self.base_url + clean_path
        if clean_params:
            url += "?" + urllib.parse.urlencode(clean_params)
        cached = self._cache_get(url)
        if cached is not None:
            return cached
        headers = {"X-RapidAPI-Key": key, "X-RapidAPI-Host": self.host,
                   "Accept": "application/json"}
        try:
            result = self._fetch(url, headers)
        except Spotify23Error:
            raise
        except Exception as e:  # DNS, timeout, bad JSON, ...
            raise Spotify23Error(
                f"Spotify23 request failed ({clean_path}): {e}") from e
        if isinstance(result, tuple):
            status = result[0] if result else None
            data = result[1] if len(result) > 1 else None
        else:
            status, data = None, None
        if status == 404 and allow_404:
            return None
        if status is None or status >= 400 or not isinstance(data, (dict, list)):
            detail = None
            if isinstance(data, dict):
                detail = data.get("message") or data.get("error")
                if isinstance(detail, dict):
                    detail = detail.get("message")
            raise Spotify23Error(
                f"Spotify23 {clean_path} returned HTTP {status}"
                + (f": {detail}" if detail else ""),
                status=status if isinstance(status, int) else None)
        self._cache_put(url, data)
        return data

    # ------------------------------ search ------------------------------- #
    def search(self, q: str, type: str = "tracks", limit: int = 20,
               offset: int = 0) -> dict:
        """Search one entity type -> {source, query, type, results, ...}.

        ``type`` is tracks|albums|artists|playlists (singular aliases
        accepted). Raises Spotify23NotConfigured without a key.
        """
        entity_type = _SEARCH_ALIASES.get(str(type or "").strip().lower(),
                                          str(type or "").strip().lower())
        if entity_type not in SEARCH_TYPES:
            raise ValueError(
                f"type must be one of {', '.join(SEARCH_TYPES)}")
        query = str(q or "").strip()
        if not query:
            raise ValueError("q is required")
        limit = max(1, min(50, int(limit or 20)))
        offset = max(0, int(offset or 0))
        data = self._get("/search/", {"q": query, "type": entity_type,
                                      "offset": offset, "limit": limit})
        section = data.get(entity_type) if isinstance(data, dict) else None
        if section is None and isinstance(data, dict):
            section = data.get("results") or data.get("items") or data
        items = section.get("items") if isinstance(section, dict) else section
        total = _int_or_none(section.get("total")) \
            if isinstance(section, dict) else None
        normalize = _NORMALIZERS[entity_type]
        results = [item for item in
                   (normalize(entry) for entry in items or []
                    if isinstance(entry, dict)) if item]
        return {"source": SOURCE, "query": query, "type": entity_type,
                "results": results[:limit],
                "total": total if total is not None else len(results),
                "limit": limit, "offset": offset}

    # ------------------------------ lookups ------------------------------ #
    def _lookup(self, path: str, list_key: str, entity_id: str,
                normalize: Callable[[Any], Optional[dict]]
                ) -> Optional[dict]:
        data = self._get(path, {"ids": entity_id}, allow_404=True)
        if data is None:
            return None
        if isinstance(data, dict) and isinstance(data.get(list_key), list):
            entries = [e for e in data[list_key] if isinstance(e, dict)]
            return normalize(entries[0]) if entries else None
        if isinstance(data, list):
            entries = [e for e in data if isinstance(e, dict)]
            return normalize(entries[0]) if entries else None
        singular = list_key.rstrip("s")
        if isinstance(data, dict) and isinstance(data.get(singular), dict):
            return normalize(data[singular])
        return normalize(data)

    def track(self, track_id: str) -> Optional[dict]:
        """One track by Spotify id/URI/URL, or None when not found."""
        return self._lookup("/tracks/", "tracks",
                            _clean_id(track_id, "track"), normalize_track)

    def album(self, album_id: str) -> Optional[dict]:
        """One album (with tracks when upstream includes them) or None."""
        return self._lookup("/albums/", "albums",
                            _clean_id(album_id, "album"), normalize_album)

    def artist(self, artist_id: str) -> Optional[dict]:
        """One artist by Spotify id/URI/URL, or None when not found."""
        return self._lookup("/artists/", "artists",
                            _clean_id(artist_id, "artist"), normalize_artist)

    def lyrics(self, track_id: str) -> dict:
        """Lyrics for a Spotify track id -> normalize_lyrics() shape.

        ``available: False`` (not an exception) when upstream has no
        lyrics; raises Spotify23NotConfigured without a key.
        """
        clean_id = _clean_id(track_id, "track")
        data = self._get("/track_lyrics/", {"id": clean_id},
                         allow_404=True)
        if data is None:
            return normalize_lyrics(None, track_id=clean_id)
        return normalize_lyrics(data, track_id=clean_id)


_default_client: Optional[Spotify23Client] = None
_default_lock = threading.Lock()


def default_spotify23_client() -> Spotify23Client:
    """Process-wide singleton so the TTL cache is shared.

    Always returns a client (even unconfigured) so callers can use
    ``.status()`` / ``.configured`` and catch
    :class:`Spotify23NotConfigured` from data methods. The key is
    read from the environment per call.
    """
    global _default_client
    with _default_lock:
        if _default_client is None:
            _default_client = Spotify23Client()
        return _default_client
